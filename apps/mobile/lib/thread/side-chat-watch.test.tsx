// @vitest-environment jsdom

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
  ["다시 읽힘(폰의 시계가 빠름)", undefined, undefined],
  ["서버가 다른 까닭으로 거절함", { status: 500 }, undefined],
  ["닿지 않음", { status: 503 }, "elsewhere"],
])("시간이 다 됐을 때 %s", async (label, failure, expected) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const until = new Date(Date.now() + 60_000).toISOString();
  const refresh = vi.fn(async () => {
    if (failure) throw Object.assign(new Error(label), failure);
  });
  let end: ReturnType<typeof useSideChatEnd>;
  function Probe() {
    useSideChatWatch({ id: label, until, refresh });
    end = useSideChatEnd(label);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));
  // 소식을 듣고 읽지 못한 것만으로는 끝난 것이 아니다.
  await act(async () => space.news());
  await act(async () => vi.advanceTimersByTimeAsync(59_000));
  // 뒤에 있는 동안에는 재지 않고, 돌아왔을 때 지났으면 바로 본다.
  app.foreground = false;
  await act(async () => root.render(createElement(Probe)));
  await act(async () => vi.advanceTimersByTimeAsync(1_000));
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(end).toBeUndefined();
  app.foreground = true;
  await act(async () => root.render(createElement(Probe)));
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(end).toBe(expected);
  act(() => root.unmount());
});
