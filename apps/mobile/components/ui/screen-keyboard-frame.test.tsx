// @vitest-environment jsdom

import type { ReactNode } from "react";
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CallKeyboardContext } from "../../lib/calls/call-keyboard-context";
import { ScreenKeyboardFrame } from "./screen-keyboard-frame";

type Handler = Record<string, ((event: { height: number }) => void) | undefined>;
const keyboard = vi.hoisted(() => ({ height: { value: 0 }, handler: {} as Handler }));

vi.mock("react-native-reanimated", () => ({
  default: {
    View: ({ style, children }: { style: object[]; children: ReactNode }) =>
      createElement("div", { "data-room": "", style: Object.assign({}, ...style) }, children),
  },
  useAnimatedStyle: (style: () => object) => style(),
  useSharedValue: (initial: number) => {
    const [value, setValue] = useState(initial);
    return {
      get value() {
        return value;
      },
      set value(next) {
        setValue(next);
      },
    };
  },
}));
// 라이브러리가 알려 주는 것 가운데 자판의 높이만 준다. 커서가 있는 글 칸에 기대면 이 시험이 깨진다.
vi.mock("react-native-keyboard-controller", () => ({
  useKeyboardContext: () => ({ reanimated: { height: keyboard.height } }),
  useKeyboardHandler: (handler: Handler) => {
    keyboard.handler = handler;
  },
}));

let root: ReturnType<typeof createRoot>;
let page: HTMLElement;
const show = (call = false) =>
  act(() =>
    root.render(
      <CallKeyboardContext.Provider value={call}>
        <ScreenKeyboardFrame>화면</ScreenKeyboardFrame>
      </CallKeyboardContext.Provider>,
    ),
  );
const send = (name: string, height: number) => act(() => keyboard.handler[name]?.({ height }));
function room() {
  const frame = page.querySelector<HTMLElement>("[data-room]")!;
  expect(frame.textContent).toBe("화면");
  return Number.parseFloat(frame.style.paddingBottom);
}

beforeEach(() => {
  keyboard.height.value = 0;
  page = document.createElement("div");
  root = createRoot(page);
});
afterEach(() => act(() => root.unmount()));

describe("화면 아래를 자판만큼 비우는 틀", () => {
  it("자판이 뜨기 시작할 때 한 번에 비우고, 내려가기 시작하면 다시 채운다", () => {
    show();
    expect(room()).toBe(0);
    send("onStart", 336);
    expect(room()).toBe(336);
    send("onMove", 120);
    expect(room()).toBe(336);
    send("onStart", 0);
    expect(room()).toBe(0);
  });

  it("자판이 뜬 채로 열린 화면도 비우고, 닫히면 채운다", () => {
    keyboard.height.value = -336;
    show();
    expect(room()).toBe(336);
    send("onEnd", 0);
    expect(room()).toBe(0);
  });

  it("통화 중에는 바깥 틀이 올려 주므로 두 번 올리지 않는다", () => {
    show(true);
    send("onStart", 336);
    expect(room()).toBe(0);
    show(false);
    expect(room()).toBe(336);
  });
});
