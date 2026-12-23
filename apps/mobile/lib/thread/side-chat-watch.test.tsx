// @vitest-environment jsdom

import { deferred } from "@rakazo/core/test-async";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useSideChatEnd } from "./side-chat-end";
import { useSideChatWatch } from "./side-chat-watch";

const space = vi.hoisted(() => ({ news: () => {} }));
vi.mock("../api/roster-signals", () => ({
  useSpaceChanges(_kind: string, onChange: () => void, _on: boolean, options?: object) {
    // 앱으로 돌아올 때도 읽는 것이 기본이다. 뒤에 있는 동안의 소식은 오지 않는다.
    expect(options).toBeUndefined();
    space.news = onChange;
  },
}));
const app = vi.hoisted(() => ({ foreground: true }));
vi.mock("../platform/app-foreground", () => ({ useAppForeground: () => app.foreground }));

it.each([
  ["다시 읽힘(폰의 시계가 빠름)", undefined, 2, undefined],
  ["없는 대화라고 함", { status: 404 }, 2, undefined],
  ["서버가 다른 까닭으로 거절함", { status: 500 }, 3, undefined],
  ["닿지 않음", { status: 503 }, 3, "elsewhere"],
])("소식을 들었을 때와 시간이 다 됐을 때 %s", async (label, failure, reads, expected) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const until = new Date(Date.now() + 60_000).toISOString();
  const missed = () => Promise.reject(Object.assign(new Error(label), failure));
  const refresh = vi.fn(async () => {});
  let end: ReturnType<typeof useSideChatEnd>;
  function Probe() {
    useSideChatWatch(label, until, refresh);
    end = useSideChatEnd(label);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
  await act(async () => root.render(createElement(Probe)));
  // 소식을 듣고 읽지 못한 것만으로는 끝난 것이 아니다. 잠깐의 실패면 곧 다시 읽는다.
  const earlier = deferred<void>();
  refresh.mockImplementationOnce(() => earlier.promise);
  await act(async () => void space.news());
  if (failure) refresh.mockImplementationOnce(missed);
  await act(async () => void space.news());
  // 먼저 시작한 읽기가 늦게 성공해도 뒤의 실패는 다시 읽는다.
  await act(async () => earlier.resolve());
  await wait(59_000);
  // 뒤에 있는 동안에는 재지 않고, 돌아왔을 때 지났으면 바로 본다.
  app.foreground = false;
  await act(async () => root.render(createElement(Probe)));
  await wait(1_000);
  expect(refresh).toHaveBeenCalledTimes(reads);
  expect(end).toBeUndefined();
  if (failure) refresh.mockImplementation(missed);
  app.foreground = true;
  await act(async () => root.render(createElement(Probe)));
  await wait(0);
  expect(refresh).toHaveBeenCalledTimes(reads + 1);
  expect(end).toBe(expected);
  act(() => root.unmount());
});
