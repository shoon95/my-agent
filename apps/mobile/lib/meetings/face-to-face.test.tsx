// @vitest-environment jsdom

import { AI_CONSENT_REQUIRED } from "@rakazo/contracts";
import { deferred } from "@rakazo/core/test-async";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const app = vi.hoisted(() => ({ front: true }));
const voice = vi.hoisted(() => ({
  microphonePermission: vi.fn(async () => ({ granted: true })),
  recordClip: vi.fn(),
  transcribeClip: vi.fn(),
}));
const rpc = vi.hoisted(() => vi.fn());
vi.mock("../voice/voice-clip", () => voice);
vi.mock("../voice/voice", () => ({ ensureVoiceConsent: vi.fn(async () => undefined) }));
vi.mock("../api/api", () => ({ captureApiRequestContext: vi.fn(async () => ({})), rpc }));
vi.mock("../platform/app-foreground", () => ({
  currentForeground: () => app.front,
  useAppForeground: () => app.front,
  returnedFromPrompt: vi.fn(async () => undefined),
}));

import { returnedFromPrompt } from "../platform/app-foreground";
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

let root: Root;
let talk: ReturnType<typeof useFaceToFace>;
let blocked: "call" | "voice" | undefined;
let places: ReturnType<typeof useReadingPlace>[];
const scrollTo = vi.fn<(side: Side, y: number) => void>();

function Harness() {
  talk = useFaceToFace({ mine: "ko", theirs: "ja" }, blocked);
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
  blocked = undefined;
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
  blocked = "call";
  expect(await news(() => root.render(<Harness />))).toEqual(["alert", "alert"]);
  // The same alert in another language is not new.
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
  scrollTo.mockClear();
  await act(async () => again.resolve({ translation: "はい" }));
  expect(scrollTo.mock.calls).toEqual([
    ["mine", 50],
    ["theirs", 50],
  ]);
  // Never past the end, and nowhere once the reader has scrolled away.
  for (const { show } of places) show({ content: 230 });
  expect(scrollTo.mock.lastCall).toEqual(["theirs", 30]);
  scrollTo.mockClear();
  for (const { show } of places) show({ news: undefined, top: undefined });
  for (const { show } of places) show({ content: 1000 });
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
  expect(halfOf(talk, "theirs").alert).toBe("声を文字にする音声サービスを接続してください。");
  expect(halfOf(talk, "mine").alert).toBe("말소리를 글로 바꿔 주는 음성 서비스를 연결해야 해요.");
  expect(halfOf(talk, "theirs").settings).toBeUndefined();
  expect(halfOf(talk, "mine").settings).toBe("/voice");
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
  expect(halfOf(talk, "mine").alert).toContain("통화 중이에요.");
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
