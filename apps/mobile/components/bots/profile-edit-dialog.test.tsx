// @vitest-environment jsdom

import { tokensForAppearance } from "@rakazo/ui-tokens";
import type { ReactNode } from "react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { PressableProps, StyleProp, TextInputProps, ViewStyle } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTextEditDialog } from "./profile-edit-dialog";

const { platform, prompt } = vi.hoisted(() => ({
  platform: { OS: "ios" },
  prompt: vi.fn(),
}));
vi.mock("react-native", () => ({
  Platform: platform,
  Alert: { prompt },
  StyleSheet: { create: (styles: unknown) => styles, absoluteFill: {} },
  Modal: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
  Pressable: ({ children, disabled, onPress, accessibilityRole }: PressableProps) =>
    createElement(
      accessibilityRole === "button" ? "button" : "i",
      { disabled, onClick: onPress as () => void },
      children as ReactNode,
    ),
  Text: ({ children }: { children?: ReactNode }) => createElement("span", null, children),
  TextInput: ({ accessibilityLabel, autoFocus, maxLength, onChangeText, value }: TextInputProps) =>
    createElement("input", {
      "aria-label": accessibilityLabel,
      autoFocus,
      maxLength,
      value,
      onChange: (event: { target: HTMLInputElement }) => onChangeText?.(event.target.value),
    }),
  View: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
}));
vi.mock("react-native-keyboard-controller", () => ({
  KeyboardEvents: { addListener: () => ({ remove: () => {} }) },
  KeyboardAvoidingView: ({
    children,
    behavior,
    style,
  }: {
    children?: ReactNode;
    behavior?: string;
    style?: StyleProp<ViewStyle>;
  }) =>
    createElement(
      "div",
      {
        "data-behavior": behavior,
        "data-background": (style as ViewStyle).backgroundColor as string,
      },
      children,
    ),
}));
vi.mock("../../lib/appearance/appearance", () => ({
  mobileTokens: () => tokensForAppearance("light"),
}));
vi.mock("../../lib/native/native", () => ({
  native: {},
  useMobileTokens: () => tokensForAppearance("light"),
  useThemedStyles: (factory: () => unknown) => factory(),
}));
vi.mock("../native/native-symbol", () => ({ NativeSymbol: () => null }));

type Buttons = { text: string; onPress?: (value?: string) => void }[];

let ask: (value: string, onCommit: (next: string) => void) => void;
let container: HTMLElement;
let unmount: () => void;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  platform.OS = "ios";
  prompt.mockReset();
  container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  function Probe() {
    const edit = useTextEditDialog("Rename", 5);
    ask = edit.ask;
    return edit.dialog;
  }
  act(() => root.render(createElement(Probe)));
  unmount = () => {
    act(() => root.unmount());
    container.remove();
  };
});

afterEach(() => unmount());

function save(call: number, value: string) {
  const buttons = prompt.mock.calls[call]?.[2] as Buttons;
  act(() => buttons.find((button) => button.text === "Save")?.onPress?.(value));
}

describe("text edit dialog", () => {
  it("re-opens the iOS prompt with the text kept when it is too long", () => {
    const onCommit = vi.fn();
    ask("Old", onCommit);
    save(0, "Too long!");
    expect(onCommit).not.toHaveBeenCalled();
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(prompt.mock.calls[1]?.[0]).toBe("Rename");
    expect(prompt.mock.calls[1]?.[1]).toBe("Use 5 characters or fewer");
    expect(prompt.mock.calls[1]?.[4]).toBe("Too long!");
    save(1, "Short");
    expect(onCommit).toHaveBeenCalledExactlyOnceWith("Short");
    expect(prompt).toHaveBeenCalledTimes(2);
  });

  it("commits a valid trimmed value once", () => {
    const onCommit = vi.fn();
    ask("Old", onCommit);
    expect(prompt.mock.calls[0]?.[1]).toBeUndefined();
    save(0, " New ");
    expect(onCommit).toHaveBeenCalledExactlyOnceWith("New");
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it("accepts padded text when the trimmed value fits", () => {
    const onCommit = vi.fn();
    ask("Old", onCommit);
    save(0, "  Short  ");
    expect(onCommit).toHaveBeenCalledExactlyOnceWith("Short");
    expect(prompt).toHaveBeenCalledTimes(1);
  });
});

describe("안드로이드의 이름 바꾸기 창", () => {
  const field = () => container.querySelector("input");
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((item) => item.textContent === label)!;
  const press = (label: string) => act(() => button(label).click());
  function type(text: string) {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      set.call(field(), text);
      field()!.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  function open(value = "Old") {
    platform.OS = "android";
    const onCommit = vi.fn();
    act(() => ask(value, onCommit));
    expect(prompt).not.toHaveBeenCalled();
    return onCommit;
  }

  it("뒤 화면을 어둡게 비추고, 자판이 뜨면 그 위로 올라간다", () => {
    open();
    expect(
      container.querySelector("[data-behavior='padding']")?.getAttribute("data-background"),
    ).toBe(tokensForAppearance("light").overlay);
    // 제목과 칸의 이름이 같으므로 한 번만 보인다.
    expect(container.textContent).toBe("RenameCancelSave");
    expect(field()?.getAttribute("aria-label")).toBe("Rename");
    expect(document.activeElement).toBe(field());
  });

  it("고친 글을 다듬어 한 번 저장하고 닫는다. 빈 글은 저장할 수 없다", () => {
    const onCommit = open();
    expect(field()?.maxLength).toBe(5);
    type("  ");
    expect(button("Save").disabled).toBe(true);
    type(" New ");
    press("Save");
    expect(onCommit).toHaveBeenCalledExactlyOnceWith("New");
    expect(field()).toBeNull();
  });

  it("취소하면 저장하지 않고 닫고, 다시 열면 처음 글이 보인다", () => {
    const onCommit = open();
    type("New");
    press("Cancel");
    expect(field()).toBeNull();
    expect(onCommit).not.toHaveBeenCalled();
    act(() => ask("Old", onCommit));
    expect(field()?.value).toBe("Old");
  });
});
