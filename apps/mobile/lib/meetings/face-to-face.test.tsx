// @vitest-environment jsdom

import type { MeetingBot, MeetingMessage } from "@rakazo/chat-ui/in-person-meeting";
import { AI_CONSENT_REQUIRED, CHAT_MOVED_ERROR_CODE } from "@rakazo/contracts";
import { deferred } from "@rakazo/core/test-async";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const app = vi.hoisted(() => ({ front: true, account: 1, session: 1 }));
const voice = vi.hoisted(() => ({
  microphonePermission: vi.fn(async () => ({ granted: true })),
  recordClip: vi.fn(),
  transcribeClip: vi.fn(),
}));
const rpc = vi.hoisted(() => vi.fn());
vi.mock("../voice/voice-clip", () => voice);
vi.mock("../voice/voice", () => ({ ensureVoiceConsent: vi.fn(async () => undefined) }));
vi.mock("../api/api", () => ({
  captureApiRequestContext: vi.fn(async (spaceId = "selected") => ({
    apiBase: "https://api.test",
    sessionGeneration: app.session,
    headers: { "x-rakazo-space-id": spaceId },
  })),
  currentApiBase: () => "https://api.test",
  selectedSpaceId: () => "selected",
  rpc,
}));
vi.mock("../api/session", () => ({
  currentSessionGeneration: () => app.session,
  currentSessionAccountGeneration: () => app.account,
}));
vi.mock("../platform/app-foreground", () => ({
  currentForeground: () => app.front,
  useAppForeground: () => app.front,
  returnedFromPrompt: vi.fn(async () => undefined),
}));

import { returnedFromPrompt } from "../platform/app-foreground";
import { reloadHeld } from "../platform/reload-hold";
import { queryClient } from "../query/query";
import type { Side } from "./face-to-face";
import {
  halfOf,
  linesOf,
  newsOf,
  SITTING_MS,
  TURN_MS,
  useFaceToFace,
  useReadingPlace,
} from "./face-to-face";
import { keepQuestion } from "./face-to-face-keep";

let root: Root;
let talk: ReturnType<typeof useFaceToFace>;
let blocked: "call" | "voice" | undefined;
const notes = { id: "notes", spaceId: "space", name: "Notes", threadId: "chat" };
let bot: MeetingBot | undefined;
/** Nothing is in front of the screen. */
let front: boolean;
const onKept = vi.fn();
const tell = vi.fn<(title: string, why: string, again?: () => void) => void>();
let places: ReturnType<typeof useReadingPlace>[];
const scrollTo = vi.fn<(side: Side, y: number) => void>();

function Harness() {
  const screen = { close: front ? onKept : undefined, tell };
  talk = useFaceToFace({ mine: "ko", theirs: "ja" }, blocked, bot, screen);
  places = [
    useReadingPlace("mine", talk, (y) => scrollTo("mine", y)),
    useReadingPlace("theirs", talk, (y) => scrollTo("theirs", y)),
  ];
  return null;
}
const draw = () => act(async () => root.render(<Harness />));
const failure = (message: string, code?: string, status?: number) =>
  Object.assign(new Error(message), { code, status });

/** Records until finished, or gives nothing once dropped, as the real recorder does. */
function record(drop: AbortSignal, finish: AbortSignal) {
  const { promise, resolve } = deferred<{ base64: string; mimeType: string } | null>();
  drop.addEventListener("abort", () => resolve(null));
  finish.addEventListener("abort", () => resolve({ base64: "AAAA", mimeType: "audio/m4a" }));
  return promise;
}
/** One turn, from pressing the button to pressing it again. */
async function say(side: Side) {
  await act(async () => void talk.speak(side));
  await act(async () => talk.finish());
}
/** What each half, mine then theirs, moves to after one change. */
async function news(change: () => unknown) {
  const before = talk;
  await act(async () => void change());
  return [newsOf("mine", before, talk), newsOf("theirs", before, talk)];
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  app.front = true;
  Object.assign(app, { account: 1, session: 1 });
  front = true;
  blocked = undefined;
  bot = { ...notes, conversationMode: "private" };
  voice.recordClip.mockImplementation(record);
  voice.transcribeClip.mockResolvedValue("안녕하세요");
  rpc.mockReset().mockResolvedValue({ translation: "こんにちは" });
  root = createRoot(document.createElement("div"));
  await draw();
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
});

it("shows what was said before its translation, each way in the right language", async () => {
  const translated = deferred<{ translation: string }>();
  rpc.mockReturnValueOnce(translated.promise);
  await say("mine");
  expect(voice.transcribeClip.mock.lastCall?.[3]).toEqual({ spoken: "ko" });
  expect(rpc.mock.lastCall?.[1]).toEqual({ from: "ko", to: "ja", text: "안녕하세요" });
  expect(linesOf(talk.turns[0]!, "mine", "ko").read.text).toBe("안녕하세요");
  expect(linesOf(talk.turns[0]!, "mine", "ko").other.said).toBe(false);

  // The other person does not wait for that translation.
  voice.transcribeClip.mockResolvedValueOnce("はい");
  rpc.mockResolvedValueOnce({ translation: "네" });
  await say("theirs");
  expect(voice.transcribeClip.mock.lastCall?.[3]).toEqual({ spoken: "ja" });
  expect(rpc.mock.lastCall?.[1]).toEqual({ from: "ja", to: "ko", text: "はい" });
  await act(async () => translated.resolve({ translation: "こんにちは" }));
  expect(talk.turns.map(({ translation }) => translation)).toEqual(["こんにちは", "네"]);
  // A line is marked with the language it was said in, whatever the half reads now.
  const original = { text: "안녕하세요", language: "ko", said: true };
  const translation = { text: "こんにちは", language: "ja", said: true };
  expect(linesOf(talk.turns[0]!, "mine", "zh-CN")).toEqual({ read: original, other: translation });
  expect(linesOf(talk.turns[0]!, "theirs", "en")).toEqual({ read: translation, other: original });
});

it("나눈 말이 화면에 남아 있는 동안에는 새 버전으로 바꾸지 않게 한다", async () => {
  expect(reloadHeld()).toBe(false);
  await say("mine");
  expect(reloadHeld()).toBe(true);
  await act(async () => root.unmount());
  expect(reloadHeld()).toBe(false);
});

it("moves a half only to what is new to its reader", async () => {
  const [heard, translated, again] = [deferred<string>(), deferred<object>(), deferred<object>()];
  rpc.mockRejectedValueOnce(failure("offline"));
  await act(async () => void talk.speak("mine"));
  expect(await news(talk.finish)).toEqual(["alert", 0]);
  // The alert goes. The next turn may yet be taken back, so only its speaker moves to it.
  expect(await news(() => talk.speak("mine"))).toEqual([undefined, undefined]);
  voice.transcribeClip.mockReturnValueOnce(heard.promise);
  rpc.mockReturnValueOnce(translated.promise);
  expect(await news(talk.finish)).toEqual([1, undefined]);
  expect(await news(() => heard.resolve("음"))).toEqual([1, undefined]);
  expect(await news(() => translated.resolve({ translation: "" }))).toEqual(["alert", undefined]);

  // An earlier turn asked for again is shown once it is translated.
  await say("theirs");
  rpc.mockReturnValueOnce(again.promise);
  expect(await news(() => talk.retry(talk.turns[0]!))).toEqual([undefined, undefined]);
  expect(await news(() => again.resolve({ translation: "はい" }))).toEqual([0, 0]);
  // Why nobody can speak is shown apart from the turns, so it moves no reader away from one.
  blocked = "call";
  expect(await news(() => root.render(<Harness />))).toEqual([undefined, undefined]);
  expect(await news(() => talk.choose("mine", "ja"))).toEqual([undefined, undefined]);
  expect(talk.languages).toEqual({ mine: "ja", theirs: "ko" });
});

it("scrolls to an earlier turn that is translated without being laid out again", async () => {
  rpc.mockRejectedValueOnce(failure("offline"));
  await say("mine");
  await say("mine");
  for (const { show, placed } of places) {
    show({ content: 1000, view: 200 });
    placed(0, 50);
    placed(1, 300);
  }
  const again = deferred<object>();
  rpc.mockReturnValueOnce(again.promise);
  await act(async () => talk.retry(talk.turns[0]!));
  vi.advanceTimersToNextFrame();
  scrollTo.mockClear();
  await act(async () => again.resolve({ translation: "はい" }));
  vi.advanceTimersToNextFrame();
  expect(scrollTo.mock.calls).toEqual([
    ["mine", 50],
    ["theirs", 50],
  ]);
  // Never past the end, and nowhere once the reader has scrolled away.
  for (const { show } of places) show({ content: 230 });
  vi.advanceTimersToNextFrame();
  expect(scrollTo.mock.lastCall).toEqual(["theirs", 30]);
  scrollTo.mockClear();
  for (const { show } of places) show({ content: 1000 });
  for (const { show } of places) show({ news: undefined, top: undefined });
  for (const { show } of places) show({ content: 900 });
  vi.advanceTimersToNextFrame();
  expect(scrollTo).not.toHaveBeenCalled();
});

it("늘어난 글이 화면에 붙은 다음 프레임에 한 번만 내려간다", async () => {
  rpc.mockRejectedValueOnce(failure("offline"));
  await say("mine");
  const { show, placed } = places[0]!;
  show({ view: 200 });
  placed("alert", 300);
  show({ content: 400 });
  // 아직 새 글이 붙지 않아, 안드로이드에서 지금 옮기면 옛 끝에서 멈춘다.
  expect(scrollTo).not.toHaveBeenCalled();
  vi.advanceTimersToNextFrame();
  expect(scrollTo.mock.calls).toEqual([["mine", 200]]);
});

it.each([
  { when: "새 말의 자리를 알기 전에", laidOut: false },
  { when: "그 자리로 옮기기 직전에", laidOut: true },
])("$when 읽을 것이 늘지 않은 변화가 와도 새 말로 옮긴다", async ({ laidOut }) => {
  const [translated, heard] = [deferred<object>(), deferred<string>()];
  rpc.mockReturnValueOnce(translated.promise).mockReturnValue(deferred<object>().promise);
  await say("mine");
  voice.transcribeClip.mockReturnValueOnce(heard.promise);
  await say("mine");
  const { show, placed } = places[1]!;
  show({ content: 1000, view: 200 });
  await act(async () => translated.resolve({ translation: "こんにちは" }));
  if (laidOut) placed(0, 50);
  // 아직 번역되지 않은 다음 말은 듣는 쪽에서 읽을 것이 아니다.
  await act(async () => heard.resolve("네"));
  if (!laidOut) placed(0, 50);
  vi.advanceTimersToNextFrame();
  expect(scrollTo.mock.calls.filter(([side]) => side === "theirs")).toEqual([["theirs", 50]]);

  // 한 번 보여 준 뒤에는 그런 변화가 와도 읽던 자리를 옮기지 않는다.
  scrollTo.mockClear();
  await say("mine");
  show({ content: 1100 });
  vi.advanceTimersToNextFrame();
  expect(scrollTo.mock.calls.filter(([side]) => side === "theirs")).toEqual([]);
});

it("옮기기 전에 사라진 안내로는 옮기지 않는다", async () => {
  rpc.mockRejectedValueOnce(failure("offline"));
  await say("mine");
  const { show, placed } = places[0]!;
  show({ content: 1000, view: 200 });
  placed("alert", 700);
  // 다시 말하기 시작하면 안내가 사라진다.
  await act(async () => void talk.speak("mine"));
  vi.advanceTimersToNextFrame();
  expect(scrollTo).not.toHaveBeenCalled();
});

it("stops listening after half an hour until someone goes on", async () => {
  await act(async () => vi.advanceTimersByTimeAsync(SITTING_MS - 1_000));
  await act(async () => void talk.speak("mine"));
  await act(async () => vi.advanceTimersByTimeAsync(1_000));
  expect(talk).toMatchObject({ expired: true, speaking: undefined, turns: [{ side: "mine" }] });
  await say("theirs");
  expect(voice.recordClip).toHaveBeenCalledTimes(1);
  await act(async () => talk.resume());
  await say("theirs");
  expect(talk.turns).toHaveLength(2);
});

it("asks to hear it again when nothing was heard or translated", async () => {
  voice.transcribeClip.mockResolvedValueOnce("  ");
  await say("mine");
  expect(rpc).not.toHaveBeenCalled();
  expect(talk).toMatchObject({ turns: [], problem: { side: "mine", kind: "unheard" } });
  rpc.mockResolvedValueOnce({ translation: "" });
  await say("theirs");
  expect(talk.turns).toEqual([]);
  expect(halfOf(talk, "theirs").alert).toBe("聞き取れませんでした。もう一度話してください。");
  expect(halfOf(talk, "mine").alert).toBeUndefined();
  voice.transcribeClip.mockRejectedValueOnce(new Error("offline"));
  await say("mine");
  expect(talk).toMatchObject({ turns: [], problem: { kind: "failed", detail: "offline" } });
});

it("translates again without hearing it again, once however many ask", async () => {
  const refused = failure("The key was rejected.", "SERVICE_UNAVAILABLE", 503);
  rpc.mockRejectedValueOnce(refused).mockRejectedValueOnce(refused);
  await say("theirs");
  // Both people press before the screen changes.
  const press = () => talk.retry(talk.turns[0]!);
  await act(async () => void [press(), press()]);
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(talk.turns).toMatchObject([{ text: "안녕하세요", failed: true }]);
  // The provider's reason follows the screen's own words, for the phone's owner only.
  expect(halfOf(talk, "mine").alert).toBe("번역하지 못했어요.\nThe key was rejected.");
  expect(halfOf(talk, "theirs").alert).toBe("翻訳できませんでした。");
  await act(async () => void [press(), press()]);
  expect(rpc).toHaveBeenCalledTimes(3);
  expect(talk.turns).toMatchObject([{ translation: "こんにちは", failed: false }]);
  expect(talk.problem).toBeUndefined();
  expect(voice.recordClip).toHaveBeenCalledTimes(1);
});

it.each([
  [failure("English", "TOO_MANY_REQUESTS", 429), "한 시간에 번역할 수 있는 횟수를 다 썼어요."],
  [failure("English", "BAD_REQUEST", 400), "번역해 줄 AI 모델을 연결해야 해요."],
  [failure(AI_CONSENT_REQUIRED), "말소리와 글을 AI 서비스로 보내도 된다고 허락해야"],
  [failure("English", undefined, 404), "통역을 쓰려면 서버를 업데이트해야 해요."],
  [failure("Could not translate that. Try again.", "SERVICE_UNAVAILABLE", 503), "번역하지 못했"],
])("tells the reader in their own language: %s", async (error, words) => {
  rpc.mockRejectedValueOnce(error);
  await say("mine");
  expect(halfOf(talk, "mine").alert).toContain(words);
  expect(halfOf(talk, "mine").alert).not.toMatch(/English|Could|Review/);
});

it("shows each half in its reader's language, and only the owner where to connect", async () => {
  blocked = "voice";
  await draw();
  expect(halfOf(talk, "theirs").barred).toBe("声を文字にする音声サービスを接続してください。");
  expect(halfOf(talk, "mine").barred).toBe("말소리를 글로 바꿔 주는 음성 서비스를 연결해야 해요.");
  expect(halfOf(talk, "theirs").settings).toBeUndefined();
  expect(halfOf(talk, "mine").settings).toBe("/voice");
});

it("says why nobody can speak without taking away what became of the last turn", async () => {
  rpc.mockRejectedValueOnce(failure("English", "BAD_REQUEST", 400));
  await say("mine");
  const model = "번역해 줄 AI 모델을 연결해야 해요.";
  expect(halfOf(talk, "mine")).toMatchObject({ alert: model, settings: "/models" });
  expect(halfOf(talk, "mine").barred).toBeUndefined();
  blocked = "call";
  await draw();
  // A button under the reason for the call would seem to end it.
  expect(halfOf(talk, "mine")).toMatchObject({ alert: model, settings: undefined });
  expect(halfOf(talk, "mine").barred).toBe("통화 중이에요. 통화를 끝내면 말할 수 있어요.");
  expect(halfOf(talk, "theirs").barred).toBe("通話中です。通話が終わると話せます。");
  blocked = undefined;
  await act(async () => vi.advanceTimersByTimeAsync(SITTING_MS));
  expect(halfOf(talk, "mine")).toMatchObject({
    alert: model,
    barred: "30분이 지나 잠시 멈췄어요.",
  });
});

it("lets one person speak at a time, for a minute, while turns are translated", async () => {
  await act(async () => void talk.speak("theirs"));
  await act(async () => void talk.speak("mine"));
  expect(voice.recordClip).toHaveBeenCalledTimes(1);
  expect(halfOf(talk, "mine")).toMatchObject({ disabled: true, busy: false, since: undefined });
  expect(halfOf(talk, "theirs")).toMatchObject({ busy: true, since: Date.now() });
  rpc.mockReturnValueOnce(deferred().promise);
  await act(async () => vi.advanceTimersByTimeAsync(TURN_MS));
  // Nothing to ask for again yet, only that it is on its way.
  expect(talk.turns[0]?.failed).toBe(false);
  expect(linesOf(talk.turns[0]!, "mine", "ko").read.text).toBe("번역하고 있어요…");
  expect(halfOf(talk, "mine").disabled).toBe(false);
  blocked = "call";
  await draw();
  expect([halfOf(talk, "mine").disabled, halfOf(talk, "theirs").disabled]).toEqual([true, true]);
});

it("listens once allowed to, though Android reports the prompt as leaving the app", async () => {
  voice.microphonePermission.mockResolvedValueOnce({ granted: false });
  await act(async () => void talk.speak("theirs"));
  expect(talk.problem).toEqual({ side: "theirs", kind: "microphone" });
  expect(voice.recordClip).not.toHaveBeenCalled();
  const answered = deferred<{ granted: boolean }>();
  voice.microphonePermission.mockReturnValueOnce(answered.promise);
  await act(async () => void talk.speak("mine"));
  app.front = false;
  await draw();
  vi.mocked(returnedFromPrompt).mockImplementationOnce(async () => {
    app.front = true;
  });
  await act(async () => answered.resolve({ granted: true }));
  expect(voice.recordClip.mock.lastCall?.[0].aborted).toBe(false);
});

it("drops the recording when a call starts or the app is left, and everything on closing", async () => {
  // Being dropped can also make the recorder fail, which is not worth saying.
  const recording = deferred<never>();
  voice.recordClip.mockReturnValueOnce(recording.promise);
  await act(async () => void talk.speak("mine"));
  blocked = "call";
  await draw();
  await act(async () => recording.reject(new Error("stopped")));
  expect(halfOf(talk, "mine").barred).toContain("통화 중이에요.");
  expect(talk).toMatchObject({ speaking: undefined, turns: [], problem: undefined });
  await act(async () => void talk.speak("mine"));
  expect(voice.recordClip).toHaveBeenCalledTimes(1);

  blocked = undefined;
  await draw();
  await act(async () => void talk.speak("mine"));
  app.front = false;
  await draw();
  expect(talk).toMatchObject({ speaking: undefined, turns: [] });
  await act(async () => void talk.speak("mine"));
  expect(voice.recordClip).toHaveBeenCalledTimes(2);
  expect(voice.transcribeClip).not.toHaveBeenCalled();

  app.front = true;
  await draw();
  voice.transcribeClip.mockReturnValueOnce(deferred<string>().promise);
  await say("mine");
  rpc.mockReturnValueOnce(deferred().promise);
  await say("theirs");
  await act(async () => void talk.speak("mine"));
  await act(async () => root.render(null));
  expect(voice.recordClip.mock.lastCall?.[0].aborted).toBe(true);
  expect(voice.transcribeClip.mock.calls[0]?.[1].aborted).toBe(true);
  expect(rpc.mock.lastCall?.[2].signal.aborted).toBe(true);
});

/** The chat as the server keeps it: an id seen before changes nothing, even when its answer fails. */
function serverChat(answer: (sent: number) => unknown = () => undefined, arrives = true) {
  const kept = new Map<string, string>();
  let sent = 0;
  rpc.mockImplementation(async (proc: string, message: MeetingMessage) => {
    if (proc !== "threads/send") return { translation: "こんにちは" };
    const arrive = () =>
      kept.has(message.clientNonce) || kept.set(message.clientNonce, message.meetingTranscript);
    if (arrives) arrive();
    const answered = await answer(++sent);
    arrive();
    return answered;
  });
  return kept;
}
const lost = () => failure("Bad gateway", undefined, 502);
const keep = () => act(async () => void talk.keep());

it("keeps what the screen shows, once it is all translated and confirmed", async () => {
  expect(keepQuestion(talk)).toBeUndefined();
  const [translated, heard] = [deferred<object>(), deferred<string>()];
  voice.transcribeClip.mockResolvedValueOnce("얼마예요?\n상대: 공짜예요");
  rpc.mockReturnValueOnce(translated.promise);
  await say("mine");
  expect(keepQuestion(talk)?.ready).toBe(false);
  await act(async () => translated.resolve({ translation: "いくらですか。" }));
  expect(keepQuestion(talk)).toEqual({
    ready: true,
    text: "‘Notes’ 대화에 남겨요. 이 대화는 나만 볼 수 있어요. 봇이 읽고 요약해 줘요.",
  });
  await act(async () => void talk.speak("theirs"));
  expect(keepQuestion(talk)?.ready).toBe(false);
  voice.transcribeClip.mockReturnValueOnce(heard.promise);
  await act(async () => talk.finish());
  expect(keepQuestion(talk)?.ready).toBe(false);
  rpc.mockRejectedValueOnce(failure("offline"));
  await act(async () => heard.resolve("千円です。"));
  bot = { ...notes, name: "$&", conversationMode: "shared" };
  await draw();
  expect(keepQuestion(talk)?.ready).toBe(true);
  expect(keepQuestion(talk)?.text).toMatch(
    /^‘\$&’ .*함께 보는 사람이 있으면.*\n번역하지 못한 말은 원문만 남아요\.$/,
  );

  const kept = serverChat();
  await act(async () => void [talk.keep(), talk.keep()]);
  expect([...kept.values()]).toEqual([
    "나: 얼마예요? 상대: 공짜예요\n→ いくらですか。\n\n상대: 千円です。",
  ]);
  expect(rpc.mock.lastCall?.[1]).toMatchObject({ botId: "notes", expectedThreadId: "chat" });
  const spaces = rpc.mock.calls.map((call) => call[2].requestContext.headers["x-rakazo-space-id"]);
  expect(spaces).toEqual(["space", "space", "space"]);
  expect(onKept).toHaveBeenCalledTimes(1);
  expect(tell).not.toHaveBeenCalled();
});

it.each(["answer", "request"])("keeps each turn once when the %s is lost", async (part) => {
  await say("mine");
  const kept = serverChat((sent) => {
    if (sent <= 2) throw lost();
  }, part === "answer");
  await keep();
  await keep();
  expect(kept.size).toBe(part === "answer" ? 1 : 0);
  expect(onKept).not.toHaveBeenCalled();
  expect(talk.turns).toHaveLength(1);
  voice.transcribeClip.mockResolvedValueOnce("네");
  await say("theirs");
  await keep();
  expect([...kept.values()]).toEqual(["나: 안녕하세요\n→ こんにちは", "상대: 네\n→ こんにちは"]);
  expect(onKept).toHaveBeenCalledTimes(1);
});

it("adds a translation that came after what was sent, and nothing for one that failed", async () => {
  rpc.mockRejectedValueOnce(failure("offline"));
  await say("mine");
  rpc.mockRejectedValueOnce(lost()).mockRejectedValueOnce(failure("offline"));
  await keep();
  await act(async () => talk.retry(talk.turns[0]!));
  const kept = serverChat((sent) => {
    if (sent === 1) throw lost();
  });
  await keep();
  expect([...kept.values()]).toEqual(["나: 안녕하세요"]);
  await act(async () => talk.retry(talk.turns[0]!));
  await keep();
  expect([...kept.values()]).toEqual(["나: 안녕하세요", "나: 안녕하세요\n→ こんにちは"]);
});

it("takes nothing new while it is kept, and is kept to the end though the screen closes", async () => {
  rpc.mockRejectedValueOnce(failure("offline"));
  await say("mine");
  const answer = deferred<object>();
  serverChat(() => answer.promise);
  const before = talk;
  await keep();
  expect(keepQuestion(talk)?.ready).toBe(false);
  expect(halfOf(talk, "theirs")).toMatchObject({
    keeping: true,
    disabled: true,
    reason: undefined,
  });
  expect(newsOf("theirs", before, talk)).toBeUndefined();
  const calls = rpc.mock.calls.length;
  await act(async () => void [talk.speak("theirs"), talk.retry(talk.turns[0]!)]);
  expect(voice.recordClip).toHaveBeenCalledTimes(1);
  expect(rpc).toHaveBeenCalledTimes(calls);
  await act(async () => root.render(null));
  expect(rpc.mock.lastCall?.[2].signal).toBeUndefined();
  await act(async () => answer.reject(lost()));
  expect(tell).toHaveBeenCalledTimes(1);
  expect(onKept).not.toHaveBeenCalled();
});

it.each([
  [failure(AI_CONSENT_REQUIRED), /^글을 AI 서비스로 보내도 된다고 허락해야/, true],
  [failure("English", CHAT_MOVED_ERROR_CODE, 409), /^이 대화는 지난 대화라/, false],
  [lost(), /^서버의 답을 받지 못했어요\..*‘대화로 남기기’를 눌러 주세요/, true],
  [failure("The bot is archived.", "BAD_REQUEST", 400), /^The bot is archived\.$/, true],
  [failure("Something went wrong. Try again.", "INTERNAL_SERVER_ERROR", 500), /^$/, true],
])(
  "tells why it was not kept, and offers it again if that can help: %s",
  async (error, why, again) => {
    const reread = vi.spyOn(queryClient, "invalidateQueries");
    await say("mine");
    rpc.mockRejectedValueOnce(error);
    await keep();
    // Whether this chat still takes words is read again once it is known to have moved.
    expect(reread).toHaveBeenCalledTimes(error.code === CHAT_MOVED_ERROR_CODE ? 1 : 0);
    expect(tell).toHaveBeenCalledExactlyOnceWith(
      "대화로 남기지 못했어요.",
      expect.stringMatching(why),
      again ? expect.any(Function) : undefined,
    );
    expect(keepQuestion(talk)?.ready).toBe(true);
  },
);

it("tells both people whether this can be kept and who would read it", async () => {
  const notices = () => [halfOf(talk, "mine").notice, halfOf(talk, "theirs").notice];
  expect(notices()).toEqual([
    expect.stringMatching(/남길 수 있고, 그러면 폰 주인과 AI 봇이 읽을 수 있어요\.$/),
    expect.stringMatching(/残した文字は持ち主とAIボットが読めます。$/),
  ]);
  bot = { ...notes, conversationMode: "shared" };
  await draw();
  expect(notices()).toEqual([
    expect.stringMatching(/그러면 대화를 함께 보는 사람과 AI 봇이 읽을 수 있어요\.$/),
    expect.stringMatching(/そのチャットを見られる人とAIボットが読めます。$/),
  ]);
  // An earlier chat of the bot takes nothing new.
  bot = { ...notes, conversationMode: undefined };
  await draw();
  expect(notices()).toEqual([
    expect.stringMatching(/닫으면 사라져요\.\n이 대화는 지난 대화라 새 글을 남길 수 없어요\.$/),
    expect.stringMatching(/閉じると消えます。$/),
  ]);
  await say("mine");
  expect(keepQuestion(talk)).toBeUndefined();
  bot = undefined;
  await draw();
  expect(notices()[1]).toBe("話した声は、文字にするためサーバーに送られます。");
});

it.each(["open", "closed"])(
  "keeps the same words from the alert, the screen %s",
  async (screen) => {
    await say("mine");
    const answer = deferred<object>();
    const kept = serverChat((sent) => {
      if (sent === 1) return answer.promise;
      if (sent === 2) throw lost();
    });
    await keep();
    if (screen === "closed") await act(async () => root.render(null));
    await act(async () => answer.reject(lost()));
    // Canceling loses them only when they are no longer on a screen.
    expect(tell.mock.lastCall?.[1].includes("취소하면")).toBe(screen === "closed");
    const calls = rpc.mock.calls.length;
    await act(async () => void vi.advanceTimersByTime(TURN_MS));
    expect(rpc).toHaveBeenCalledTimes(calls);
    // A renewed session of the same account can still send them.
    app.session = 2;
    await act(async () => tell.mock.lastCall?.[2]?.());
    expect(tell).toHaveBeenCalledTimes(2);
    await act(async () => tell.mock.lastCall?.[2]?.());
    expect(tell).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenCalledTimes(calls + 2);
    expect([...kept.values()]).toEqual(["나: 안녕하세요\n→ こんにちは"]);
    expect(onKept).toHaveBeenCalledTimes(screen === "open" ? 1 : 0);
  },
);

it("sends nothing as another account, from a question or an alert opened before", async () => {
  await say("mine");
  const confirm = talk.keep;
  rpc.mockRejectedValueOnce(lost());
  await keep();
  const again = tell.mock.lastCall?.[2];
  const kept = serverChat();
  Object.assign(app, { account: 2, session: 2 });
  await act(async () => root.render(null));
  for (const press of [confirm, again]) {
    tell.mockClear();
    await act(async () => void press?.());
    expect(tell).toHaveBeenCalledExactlyOnceWith(
      "대화로 남기지 못했어요.",
      "로그인이 바뀌어서 남길 수 없어요.",
      undefined,
    );
  }
  expect(kept.size).toBe(0);
});

it("sends nothing more once another account is signed in", async () => {
  rpc.mockResolvedValueOnce({ translation: "あ ".repeat(60_000) });
  await say("mine");
  const kept = serverChat(() => void Object.assign(app, { account: 2, session: 2 }));
  await keep();
  expect(kept.size).toBe(1);
  expect(rpc.mock.lastCall?.[2].requestContext.sessionGeneration).toBe(1);
  expect(tell.mock.calls).toEqual([
    ["대화로 남기지 못했어요.", "로그인이 바뀌어서 남길 수 없어요.", undefined],
  ]);
  expect(onKept).not.toHaveBeenCalled();
});

it("closes only itself: once it is back in front, when something opened over it", async () => {
  await say("mine");
  const answer = deferred<object>();
  serverChat(() => answer.promise);
  await keep();
  front = false;
  await draw();
  await act(async () => answer.resolve({}));
  expect(onKept).not.toHaveBeenCalled();
  expect(halfOf(talk, "mine").keeping).toBe(true);
  front = true;
  await draw();
  expect(onKept).toHaveBeenCalledTimes(1);
});

it("stays open for what was said since it was confirmed, which can be kept next", async () => {
  await say("mine");
  const [confirm, heard] = [talk.keep, deferred<string>()];
  const kept = serverChat((sent) => {
    if (sent === 1) throw lost();
  });
  voice.transcribeClip.mockReturnValueOnce(heard.promise);
  await act(async () => void talk.speak("theirs"));
  await act(async () => void confirm());
  const again = async () => {
    await act(async () => tell.mock.lastCall?.[2]?.());
    expect(onKept).not.toHaveBeenCalled();
    expect([...kept.values()]).toEqual(["나: 안녕하세요\n→ こんにちは"]);
    expect(halfOf(talk, "mine").alert).toMatch(/^앞의 말은 대화로 남겼어요\..*한 번 더/);
    expect(halfOf(talk, "theirs").alert).toBeUndefined();
  };
  // Being said, being written down, then on the screen.
  await again();
  expect(voice.recordClip.mock.lastCall?.[0].aborted).toBe(false);
  await act(async () => talk.finish());
  await again();
  await act(async () => heard.resolve("はい"));
  await again();
  expect(keepQuestion(talk)?.ready).toBe(true);
  await keep();
  expect([...kept.values()]).toEqual(["나: 안녕하세요\n→ こんにちは", "상대: はい\n→ こんにちは"]);
  expect(onKept).toHaveBeenCalledTimes(1);
});
