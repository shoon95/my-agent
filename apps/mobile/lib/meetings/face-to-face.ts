import { useTimeout } from "@rakazo/chat-ui/hooks";
import type { MeetingBot } from "@rakazo/chat-ui/in-person-meeting";
import type { InterpreterLanguage } from "@rakazo/contracts";
import { AI_CONSENT_REQUIRED, INTERPRETER_MAX_CHARS } from "@rakazo/contracts";
import { errorCode, errorStatus, requestDeadline, VOICE_RESPONSE_TIMEOUT_MS } from "@rakazo/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ApiRequestContext } from "../api/api";
import { captureApiRequestContext, rpc } from "../api/api";
import { errorText } from "../api/user-error";
import {
  currentForeground,
  returnedFromPrompt,
  useAppForeground,
} from "../platform/app-foreground";
import { holdReload } from "../platform/reload-hold";
import { ensureVoiceConsent } from "../voice/voice";
import type { VoiceClip } from "../voice/voice-clip";
import { microphonePermission, recordClip, transcribeClip } from "../voice/voice-clip";
import type { KeepingScreen } from "./face-to-face-keep";
import { useKeeping } from "./face-to-face-keep";
import { INTERPRETER_PHRASES } from "./interpreter-phrases";

/** The longest one person speaks at a time. */
export const TURN_MS = 60_000;
/** The screen left open this long stops listening until someone says to go on. */
export const SITTING_MS = 30 * 60_000;
/** The server gives up on a translation after 20 seconds; its answer says why, so wait for it. */
const TRANSLATION_TIMEOUT_MS = 25_000;

export type Side = "mine" | "theirs";
/** One thing said. No text yet: it is being transcribed. No translation: it is on its way. */
export type Turn = {
  id: number;
  side: Side;
  from: InterpreterLanguage;
  to: InterpreterLanguage;
  text: string;
  translation?: string;
  failed?: boolean;
};
/** Why something came to nothing: the phrase that says so, and a reason for the phone's owner. */
type Why = { kind: keyof (typeof INTERPRETER_PHRASES)["ko"]; detail?: string };
/** The server's words for a failure it has no reason for. The screen says that in its own. */
const NO_REASON = [
  "Could not translate that. Try again.",
  "Translation is unavailable.",
  "Voice request failed. Try again.",
];

/** What the screen can say about a failure in its own words, or `kind` with the reason given. */
function whyOf(error: unknown, kind: Why["kind"]): Why {
  const code = errorCode(error);
  const message = error instanceof Error ? error.message : "";
  if (message === AI_CONSENT_REQUIRED) return { kind: "consent" };
  if (code === "TOO_MANY_REQUESTS") return { kind: "limit" };
  if (code === "BAD_REQUEST") return { kind: "model" };
  if (errorStatus(error) === 404) return { kind: "outdated" };
  const detail = errorText(error, "");
  return { kind, detail: NO_REASON.includes(detail) ? "" : detail };
}

/**
 * Two people taking turns at one phone. What they say lives only in this hook's state until the
 * phone's owner keeps it in the bot's chat, and each recording is deleted once it is read.
 */
export function useFaceToFace(
  starting: Record<Side, InterpreterLanguage>,
  /** Why nobody can speak for now; a recording under way is dropped. */
  stopped: "call" | "voice" | "away" | undefined,
  /** The chat this was opened from. */
  bot: MeetingBot | undefined,
  screen: KeepingScreen,
) {
  const spaceId = bot?.spaceId;
  const [languages, setLanguages] = useState(starting);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [speaking, setSpeaking] = useState<{ side: Side; since?: number }>();
  const [problem, setProblem] = useState<Why & { side: Side }>();
  const [expired, setExpired] = useState(false);
  const onMore = () => setProblem({ side: "mine", kind: "kept" });
  const keeping = useKeeping(bot, { turns, speaking }, screen, onMore);
  // The screen closes once this is kept, so nobody starts to speak.
  const blocked = keeping.pending ? ("keeping" as const) : stopped;
  const foreground = useAppForeground();
  const microphone = useRef<{ drop: AbortController; finish: AbortController }>(undefined);
  const open = useRef<AbortSignal>(undefined);
  const nextId = useRef(0);
  /** Turns being translated or done. Both people can ask for a failed one again at once. */
  const translated = useRef(new Set<number>());

  useEffect(() => {
    const screen = new AbortController();
    open.current = screen.signal;
    return () => {
      screen.abort();
      microphone.current?.drop.abort();
    };
  }, []);
  const unsaved = turns.length > 0;
  useEffect(() => (unsaved ? holdReload() : undefined), [unsaved]);
  const live = speaking?.since !== undefined;
  useEffect(() => {
    // A permission prompt also reads as leaving the app, so that only counts once it is over.
    if (stopped || (live && !foreground)) microphone.current?.drop.abort();
  }, [stopped, live, foreground]);

  const finish = () => microphone.current?.finish.abort();
  useTimeout(finish, live ? TURN_MS : null);
  const expire = () => {
    setExpired(true);
    finish();
  };
  useTimeout(expire, expired ? null : SITTING_MS);

  const change = (turn: Turn) =>
    setTurns((all) => all.map((other) => (other.id === turn.id ? turn : other)));
  function discard({ id, side }: Turn, why: Why) {
    setTurns((all) => all.filter((turn) => turn.id !== id));
    setProblem({ side, ...why });
  }

  async function speak(side: Side) {
    if (microphone.current || blocked || expired) return;
    const mine = { drop: new AbortController(), finish: new AbortController() };
    const dropped = mine.drop.signal;
    microphone.current = mine;
    setProblem(undefined);
    setSpeaking({ side });
    let clip: VoiceClip | null = null;
    let context: ApiRequestContext;
    try {
      context = await captureApiRequestContext(spaceId);
      await ensureVoiceConsent(context, undefined, dropped);
      const { granted } = await microphonePermission(dropped);
      if (granted && !currentForeground()) await returnedFromPrompt();
      if (dropped.aborted || (granted && !currentForeground())) return;
      if (!granted) return setProblem({ side, kind: "microphone" });
      setSpeaking({ side, since: Date.now() });
      clip = await recordClip(dropped, mine.finish.signal);
    } catch (error) {
      if (!dropped.aborted) setProblem({ side, ...whyOf(error, "failed") });
      return;
    } finally {
      microphone.current = undefined;
      setSpeaking(undefined);
    }
    if (!clip) return;
    const to = languages[side === "mine" ? "theirs" : "mine"];
    const turn = { id: nextId.current++, side, from: languages[side], to, text: "" };
    await transcribe(turn, clip, context);
  }

  async function transcribe(turn: Turn, clip: VoiceClip, context: ApiRequestContext) {
    setTurns((all) => [...all, turn]);
    const deadline = requestDeadline(VOICE_RESPONSE_TIMEOUT_MS, "", open.current);
    let text = "";
    try {
      text = (await transcribeClip(clip, deadline.signal, context, { spoken: turn.from })).trim();
    } catch (error) {
      return discard(turn, whyOf(error, "failed"));
    } finally {
      deadline.dispose();
    }
    // More than a minute can hold is a transcription that ran away.
    if (!text || text.length > INTERPRETER_MAX_CHARS) return discard(turn, { kind: "unheard" });
    await translate({ ...turn, text });
  }

  async function translate(said: Turn) {
    const { id, side, from, to, text } = said;
    if (translated.current.has(id)) return;
    translated.current.add(id);
    const turn = { ...said, failed: false };
    change(turn);
    try {
      const requestContext = await captureApiRequestContext(spaceId);
      const options = { requestContext, signal: open.current, timeoutMs: TRANSLATION_TIMEOUT_MS };
      const { translation } = await rpc("interpreter/translate", { from, to, text }, options);
      if (translation) change({ ...turn, translation });
      else discard(turn, { kind: "unheard" });
    } catch (error) {
      translated.current.delete(id);
      change({ ...turn, failed: true });
      setProblem({ side, ...whyOf(error, "untranslated") });
    }
  }

  const retry = (turn: Turn) => {
    if (blocked === "keeping") return;
    setProblem(undefined);
    void translate(turn);
  };
  const resume = () => setExpired(false);
  /** Choosing the other person's language trades the two. */
  const choose = (side: Side, language: InterpreterLanguage) =>
    setLanguages(({ mine, theirs }) => {
      const trade = language === (side === "mine" ? theirs : mine);
      return trade ? { mine: theirs, theirs: mine } : { mine, theirs, [side]: language };
    });
  const keep = () =>
    bot && keeping.keep({ bot, turns, words: INTERPRETER_PHRASES[languages.mine] });
  const shown = { bot, turns, languages, speaking, problem, expired, blocked };
  return { ...shown, speak, finish, retry, resume, choose, keep };
}

export type Talk = ReturnType<typeof useFaceToFace>;

/** What one half says and offers, in the language of the person reading it. */
export function halfOf(talk: Talk, side: Side) {
  const { bot, speaking, problem, expired, blocked } = talk;
  const language = talk.languages[side];
  const words = INTERPRETER_PHRASES[language];
  const owner = side === "mine";
  // Only the speaker is asked to say it again; the phone's owner hears about everything else.
  const told = problem?.side === side || (owner && problem?.kind !== "unheard");
  const keeping = blocked === "keeping";
  // Why nobody can speak. It stands where the speak button does, not among the turns, which can
  // scroll it out of sight.
  const stopped = expired ? "expired" : blocked === "away" || keeping ? undefined : blocked;
  const reason = told ? problem?.kind : undefined;
  const detail = owner && problem?.detail;
  // Until the chat is known, nothing is promised about keeping.
  const mode = bot?.conversationMode;
  const keeps = mode ? words[mode] : owner && words.past;
  const missing = stopped ?? reason;
  const settings = missing === "voice" ? "/voice" : missing === "model" ? "/models" : undefined;
  return {
    language,
    words,
    notice: [words.notice, ...(bot ? [words.clears, keeps] : [])].filter(Boolean).join("\n"),
    barred: stopped && words[stopped],
    reason,
    alert: reason && (detail ? `${words[reason]}\n${detail}` : words[reason]),
    // What is missing is connected in the phone's settings, so only its owner is sent there.
    settings: owner ? settings : undefined,
    busy: speaking?.side === side,
    since: speaking?.side === side ? speaking.since : undefined,
    disabled: Boolean(speaking || blocked),
    keeping,
  };
}

/** What a half moves to after a change: a new alert, a turn with more to read, or nothing. */
export function newsOf(side: Side, before: Talk, after: Talk) {
  const { reason } = halfOf(after, side);
  if (reason && reason !== halfOf(before, side).reason) return "alert";
  // A listener can read nothing until a turn is translated, and it may be taken back before that.
  const readable = (turn?: Turn) => {
    const own = turn?.side === side;
    return [own, own && turn.text, turn?.translation, turn?.failed && !own].filter(Boolean).length;
  };
  const old = (id: number) => before.turns.find((turn) => turn.id === id);
  return after.turns.findLast((turn) => readable(turn) > readable(old(turn.id)))?.id;
}

type Place = { news?: ReturnType<typeof newsOf>; top?: number; content: number; view: number };

/**
 * Where a half is scrolled to. What is new is shown from its top, as a long turn is read from its
 * beginning. Any other change, or scrolling away from it, leaves the reader where they are.
 */
export function useReadingPlace(side: Side, talk: Talk, scrollTo: (y: number) => void) {
  const { reason } = halfOf(talk, side);
  const seen = useRef(talk);
  const place = useRef<Place>({ content: 0, view: 0 });
  // A turn that keeps its size is not laid out again. An alert is new each time, so it always is.
  const tops = useRef(new Map<Place["news"], number>());
  const frame = useRef(0);
  // 새로 읽을 것이 생겼지만 아직 그 자리로 옮기지 않았는지.
  const waiting = useRef(false);
  useLayoutEffect(() => {
    const news = newsOf(side, seen.current, talk);
    seen.current = talk;
    // 읽을 것이 늘지 않은 변화 때문에, 아직 보여 주지 못한 것을 잊지 않는다. 사라진 안내는 잊는다.
    const kept = waiting.current && (reason || place.current.news !== "alert");
    if (news !== undefined || !kept) show({ news, top: tops.current.get(news) });
  }, [talk.turns, reason]);
  function show(changed: Partial<Place>) {
    const { news, top, content, view } = Object.assign(place.current, changed);
    cancelAnimationFrame(frame.current);
    waiting.current = news !== undefined;
    // Not laid out yet, or nothing new.
    if (top === undefined) return;
    // iOS scrolls past the end when asked to.
    const y = Math.max(0, Math.min(top, content - view));
    // 안드로이드는 한 프레임에서 스크롤을 새 글을 붙이기보다 먼저 한다. 바로 부르면 옛 끝까지만
    // 내려가 새로 늘어난 만큼 잘리므로, 글이 붙은 다음 프레임에 옮긴다.
    frame.current = requestAnimationFrame(() => {
      waiting.current = false;
      scrollTo(y);
    });
  }
  function placed(item: Place["news"], top: number) {
    if (item !== "alert") tops.current.set(item, top);
    if (item === place.current.news) show({ top });
  }
  return { show, placed };
}

/** One turn as a half shows it: the line its reader can read, then the other person's. */
export function linesOf(turn: Turn, side: Side, language: InterpreterLanguage) {
  const { translating, untranslated } = INTERPRETER_PHRASES[language];
  const waiting = { text: turn.failed ? untranslated : translating, language, said: false };
  const line = (text: string | undefined, spoken: InterpreterLanguage) =>
    text ? { text, language: spoken, said: true } : waiting;
  const original = line(turn.text, turn.from);
  const translation = line(turn.translation, turn.to);
  const own = turn.side === side;
  return own ? { read: original, other: translation } : { read: translation, other: original };
}
