import type { MeetingBot } from "@rakazo/chat-ui/in-person-meeting";
import { sendMeetingTranscript } from "@rakazo/chat-ui/in-person-meeting";
import { AI_CONSENT_REQUIRED } from "@rakazo/contracts";
import {
  isChatMovedError,
  isServerUnreachable,
  isUnreadableResponse,
  newClientId,
} from "@rakazo/core";
import { useEffect, useRef, useState } from "react";
import { currentSessionAccountGeneration } from "../api/session";
import { errorText } from "../api/user-error";
import { queryClient, rpcQuery, useSave } from "../query/query";
import type { Talk, Turn } from "./face-to-face";
import { INTERPRETER_PHRASES } from "./interpreter-phrases";

type Words = (typeof INTERPRETER_PHRASES)["ko"];

/** The conversation as it is kept: who said what on a line each, with its translation under it. */
export function conversationText(turns: readonly Turn[], { me, them }: Words) {
  const line = (text: string) => text.replace(/\s+/g, " ");
  return turns
    .map(({ side, text, translation }) => {
      const said = `${side === "mine" ? me : them}: ${line(text)}`;
      return translation ? `${said}\n→ ${line(translation)}` : said;
    })
    .join("\n\n");
}

type Said = { turns: readonly Turn[]; speaking?: unknown };
/** Nobody is speaking, and every turn is translated or could not be. */
const settled = ({ turns, speaking }: Said) =>
  !speaking && turns.every(({ failed, translation }) => failed || translation);

/** Why it was not kept, for the phone's owner. Asks for another try only when that can help. */
function whyNot(error: unknown, words: Words) {
  if (error instanceof Error && error.message === AI_CONSENT_REQUIRED) return words.unconsented;
  if (isChatMovedError(error)) return words.past;
  if (isServerUnreachable(error) || isUnreadableResponse(error)) return words.unanswered;
  const why = errorText(error, "");
  return why === errorText("") ? "" : why;
}

export type KeepingScreen = {
  /** Leaves the screen. Missing while another is in front, which it would close instead. */
  close: (() => void) | undefined;
  /** `again` sends the same words once more. Missing when that could not help. */
  tell: (title: string, why: string, again?: () => void) => void;
};

/**
 * Keeps what was said in the bot's chat, as a meeting's transcript is kept. Once confirmed it is
 * sent to the end, and a failure is told, even after the screen has closed: it is nowhere else.
 */
export function useKeeping(
  bot: MeetingBot | undefined,
  said: Said,
  { close, tell }: KeepingScreen,
  /** Kept, but the screen stays: something said since is not. */
  onMore: () => void,
) {
  // A lost answer can mean it was kept. What was sent before is sent again as it was, under the
  // same id, which keeps it once; only what is new since then goes under an id of its own.
  const sent = useRef<{ clientNonce: string; turns: Turn[]; meetingTranscript: string }[]>([]);
  const unsent = (turns: readonly Turn[]) => {
    const before = sent.current.flatMap((part) => part.turns);
    return turns.filter(
      ({ id, translation }) =>
        !before.some((turn) => turn.id === id && turn.translation === translation),
    );
  };
  const latest = useRef(said);
  latest.current = said;
  // A question or an alert stays up when another account signs in, but its words are not theirs.
  const [account] = useState(currentSessionAccountGeneration);
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);
  const [done, setDone] = useState(false);
  const front = Boolean(close);
  useEffect(() => {
    if (done) close?.();
  }, [done, front]);
  const { run, pending } = useSave({
    sensitive: true,
    target: bot && { scope: "space", spaceId: bot.spaceId },
    save: async (input: { bot: MeetingBot; turns: Turn[]; words: Words }, request) => {
      const { bot, turns, words } = input;
      const signedIn = () => currentSessionAccountGeneration() === account;
      try {
        if (!signedIn()) throw new Error(words.switched);
        const fresh = unsent(turns);
        if (fresh.length)
          sent.current.push({
            clientNonce: newClientId(),
            turns: fresh,
            meetingTranscript: conversationText(fresh, words),
          });
        for (const { clientNonce, meetingTranscript } of sent.current)
          await sendMeetingTranscript(
            { botId: bot.id, expectedThreadId: bot.threadId, clientNonce, meetingTranscript },
            (part) => request("threads/send", part),
          );
      } catch (error) {
        const moved = isChatMovedError(error);
        if (moved) void queryClient.invalidateQueries(rpcQuery("bots/get", { botId: bot.id }));
        const again = moved || !signedIn() ? undefined : () => run(input);
        const why = signedIn() ? whyNot(error, words) : words.switched;
        const lost = again && closed.current && words.gone;
        tell(words.unkept, [why, lost].filter(Boolean).join("\n"), again);
        throw error;
      }
    },
    onSaved: () => {
      const { turns } = latest.current;
      if (settled(latest.current) && !unsent(turns).length) setDone(true);
      else onMore();
    },
  });
  return { pending: pending || done, keep: run };
}

/** What the phone's owner confirms first. Nothing without words, or in a chat that takes no more. */
export function keepQuestion(talk: Talk) {
  const { bot, turns, blocked, languages } = talk;
  if (!bot?.conversationMode || !turns.some(({ text }) => text)) return;
  const words = INTERPRETER_PHRASES[languages.mine];
  const where = bot.conversationMode === "private" ? words.keepPrivate : words.keepShared;
  const said = where.replace("{bot}", () => bot.name);
  return {
    ready: settled(talk) && blocked !== "keeping",
    text: turns.some(({ failed }) => failed) ? `${said}\n${words.originalOnly}` : said,
  };
}
