// @vitest-environment jsdom
import { deferred } from "@rakazo/core/test-async";
import type { ReactNode } from "react";
import { act, createElement, createRef, forwardRef, useImperativeHandle } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NativeActionButtonProps } from "../../lib/native/native-controls";
import type { ComputerKeyboardBarHandle } from "./computer-keyboard-bar";
import { ComputerKeyboardBar } from "./computer-keyboard-bar";

type InputProps = {
  value?: string;
  multiline?: boolean;
  autoCorrect?: boolean;
  autoCapitalize?: string;
  submitBehavior?: string;
  onFocus: () => void;
  onBlur: () => void;
  onChangeText: (text: string) => void;
  onKeyPress?: (event: { nativeEvent: { key: string } }) => void;
  onSelectionChange?: (event: {
    nativeEvent: { selection: { start: number; end: number } };
  }) => void;
  onSubmitEditing: () => void;
};
const input = vi.hoisted(() => ({
  props: {} as InputProps,
  focus: (() => {}) as () => void,
  blur: (() => {}) as () => void,
  setNativeProps: (() => {}) as () => void,
  setSelection: (() => {}) as (start: number, end: number) => void,
  keyboardVisible: false,
  appState: undefined as ((state: string) => void) | undefined,
}));
vi.mock("react-native", () => ({
  AppState: {
    addEventListener: (_type: string, listener: (state: string) => void) => {
      input.appState = listener;
      return { remove: () => undefined };
    },
  },
  StyleSheet: { create: (styles: unknown) => styles },
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  TextInput: forwardRef((props: InputProps, ref) => {
    input.props = props;
    useImperativeHandle(ref, () => ({
      focus: input.focus,
      blur: input.blur,
      setNativeProps: input.setNativeProps,
      setSelection: input.setSelection,
    }));
    return null;
  }),
}));
vi.mock("react-native-keyboard-controller", () => ({
  useKeyboardState: () => input.keyboardVisible,
}));
const clipboard = vi.hoisted(() => ({ text: "", wait: undefined as Promise<void> | undefined }));
vi.mock("expo-clipboard", () => ({
  getStringAsync: async () => {
    await clipboard.wait;
    return clipboard.text;
  },
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../lib/native/native", () => ({
  useMobileTokens: () => ({}),
  useResolvedAppearance: () => "light",
}));
vi.mock("../native/native-action-button", () => ({
  NativeActionButton: (props: NativeActionButtonProps) => (
    <button
      type="button"
      aria-label={props.accessibilityLabel ?? props.label}
      aria-pressed={props.selected}
      data-size={props.size}
      data-icon={props.icon?.ios}
      onClick={props.onPress}
    >
      {props.label}
    </button>
  ),
}));

async function renderBar() {
  const view = document.createElement("div");
  const root = createRoot(view);
  const onCommand = vi.fn();
  const onOpenChange = vi.fn();
  const ref = createRef<ComputerKeyboardBarHandle>();
  input.keyboardVisible = false;
  // A focused field: focus() and blur() report back the way the native input does.
  input.focus = vi.fn(() => input.props.onFocus());
  input.blur = vi.fn(() => input.props.onBlur());
  input.setNativeProps = vi.fn();
  input.setSelection = vi.fn();
  let now = 1_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  const render = (active: boolean, screen = "1") =>
    act(async () =>
      root.render(
        createElement(ComputerKeyboardBar, { active, screen, onCommand, onOpenChange, ref }),
      ),
    );
  await render(true);
  const button = (name: string) => view.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`);
  // Whatever the field starts with; typed values below are what it holds after each keystroke.
  const start = input.props.value ?? "";
  return {
    view,
    onCommand,
    onOpenChange,
    toggle: async () => act(async () => ref.current!.toggle()),
    tapped: async (isTextField: boolean) => act(async () => ref.current!.tapped(isTextField)),
    button,
    // The extra keys show only with the keyboard.
    isOpen: () => button("Escape") !== null,
    click: async (name: string) => act(async () => button(name)!.click()),
    type: async (...values: string[]) => {
      for (const value of values) await act(async () => input.props.onChangeText(start + value));
    },
    // iOS reports some keystrokes twice before React renders again.
    typeTwice: async (...values: string[]) => {
      for (const value of values) {
        await act(async () => {
          const onChangeText = input.props.onChangeText;
          onChangeText(start + value);
          onChangeText(start + value);
        });
      }
    },
    key: async (key: string) => act(async () => input.props.onKeyPress?.({ nativeEvent: { key } })),
    setActive: render,
    select: async (start: number, end = start) =>
      act(async () =>
        input.props.onSelectionChange?.({ nativeEvent: { selection: { start, end } } }),
      ),
    later: (ms: number) => {
      now += ms;
    },
    unmount: async () => act(async () => root.unmount()),
  };
}

describe("computer keyboard accessory", () => {
  afterEach(() => vi.restoreAllMocks());

  it("toggles focus and consumes Ctrl once for keys, typing and Return", async () => {
    const bar = await renderBar();
    try {
      expect(bar.view.querySelectorAll('[data-size="compact"]')).toHaveLength(0);
      await bar.toggle();
      expect(bar.isOpen()).toBe(true);
      await bar.toggle();
      expect(bar.isOpen()).toBe(false);
      await bar.toggle();
      expect(bar.view.querySelectorAll('[data-size="compact"]')).toHaveLength(8);
      await bar.click("Control");
      expect(bar.button("Control")!.getAttribute("aria-pressed")).toBe("true");
      await bar.click("Escape");
      expect(bar.onCommand).toHaveBeenLastCalledWith({
        type: "key",
        name: "Escape",
        control: true,
      });
      expect(bar.button("Control")!.getAttribute("aria-pressed")).toBe("false");
      await bar.click("Tab");
      expect(bar.onCommand).toHaveBeenLastCalledWith({ type: "key", name: "Tab" });
      await bar.click("Control");
      await bar.type("c");
      expect(bar.onCommand).toHaveBeenLastCalledWith({ type: "char", text: "c", control: true });
      expect(bar.button("Control")!.getAttribute("aria-pressed")).toBe("false");
      await bar.click("Control");
      await act(async () => input.props.onSubmitEditing());
      expect(bar.onCommand).toHaveBeenLastCalledWith({
        type: "key",
        name: "Return",
        control: true,
      });
      expect(bar.button("Control")!.getAttribute("aria-pressed")).toBe("false");
    } finally {
      await bar.unmount();
    }
  });

  it("opens for a tapped text field and closes after a tap elsewhere", async () => {
    const bar = await renderBar();
    try {
      await bar.tapped(false);
      expect(input.blur).not.toHaveBeenCalled();
      await bar.tapped(true);
      expect(input.focus).toHaveBeenCalledTimes(1);
      expect(bar.isOpen()).toBe(true);
      // The keyboard is up now, so the next field needs nothing.
      input.keyboardVisible = true;
      await bar.setActive(true);
      await bar.tapped(true);
      expect(input.focus).toHaveBeenCalledTimes(1);
      await bar.tapped(false);
      expect(bar.isOpen()).toBe(false);
    } finally {
      await bar.unmount();
    }
  });

  it("puts its keys away with Android's Back, and one press of the button brings both back", async () => {
    const bar = await renderBar();
    const keyboard = async (visible: boolean) => {
      input.keyboardVisible = visible;
      await bar.setActive(true);
    };
    try {
      await bar.toggle();
      await keyboard(true);
      expect(bar.onOpenChange).toHaveBeenLastCalledWith(true);
      // The field keeps its focus, so nothing but the keyboard itself tells.
      await keyboard(false);
      expect(bar.isOpen()).toBe(false);
      expect(bar.onOpenChange).toHaveBeenLastCalledWith(false);
      await bar.toggle();
      expect(input.focus).toHaveBeenCalledTimes(2);
      expect(bar.isOpen()).toBe(true);
      await keyboard(true);
      expect(bar.isOpen()).toBe(true);
    } finally {
      await bar.unmount();
    }
    // Losing control takes the bar away while open; the button above must not stay pressed.
    expect(bar.onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it("keeps a keyboard opened by its button through taps elsewhere", async () => {
    const bar = await renderBar();
    try {
      await bar.toggle();
      await bar.tapped(false);
      expect(input.blur).not.toHaveBeenCalled();
      expect(bar.isOpen()).toBe(true);
    } finally {
      await bar.unmount();
    }
  });

  it("brings back a keyboard that Android's Back hid from the focused field", async () => {
    const bar = await renderBar();
    try {
      await bar.tapped(true);
      await bar.tapped(true);
      expect(input.blur).toHaveBeenCalledTimes(1);
      expect(input.focus).toHaveBeenCalledTimes(2);
      expect(bar.isOpen()).toBe(true);
    } finally {
      await bar.unmount();
    }
  });

  it("uses a single-line field that the app never writes to", async () => {
    const bar = await renderBar();
    try {
      expect(input.props.value).toBeUndefined();
      expect(input.props.multiline).toBeUndefined();
      expect(input.props.autoCorrect).toBe(false);
      expect(input.props.autoCapitalize).toBe("none");
      expect(input.props.submitBehavior).toBe("submit");
      await bar.type("ab", "b");
      expect(input.setNativeProps).not.toHaveBeenCalled();
    } finally {
      await bar.unmount();
    }
  });

  it("sends a keystroke reported twice once", async () => {
    const bar = await renderBar();
    try {
      await bar.typeTwice("4", "44");
      expect(bar.onCommand.mock.calls).toEqual([
        [{ type: "text", text: "4" }],
        [{ type: "text", text: "4" }],
      ]);
    } finally {
      await bar.unmount();
    }
  });

  it.each([
    ["Korean", "ㅎ", "하", 1],
    ["Japanese", "にほん", "日本", 3],
    ["Chinese", "ni", "你", 2],
  ])(
    "sends %s composition once and deletes the composed text",
    async (_, draft, composed, count) => {
      const bar = await renderBar();
      try {
        await bar.typeTwice("a", `a${draft}`, `a${composed}`);
        await bar.key("Backspace");
        await bar.typeTwice(`a${composed.slice(0, -1)}`);

        expect(bar.onCommand.mock.calls).toEqual([
          [{ type: "text", text: "a" }],
          [{ type: "text", text: draft }],
          [{ type: "backspace", count }],
          [{ type: "text", text: composed }],
          [{ type: "backspace", count: 1 }],
        ]);
      } finally {
        await bar.unmount();
      }
    },
  );

  it("sends a code typed digit by digit, each reported twice, with corrections and Enter", async () => {
    const bar = await renderBar();
    try {
      await bar.typeTwice("4", "48", "482", "4829", "48291", "482913");
      await bar.key("Backspace");
      await bar.typeTwice("48291");
      await bar.key("Backspace");
      await bar.typeTwice("4829", "48295", "482957");
      await act(async () => input.props.onSubmitEditing());
      expect(bar.onCommand.mock.calls.map(([command]) => command)).toEqual([
        { type: "text", text: "4" },
        { type: "text", text: "8" },
        { type: "text", text: "2" },
        { type: "text", text: "9" },
        { type: "text", text: "1" },
        { type: "text", text: "3" },
        { type: "backspace", count: 1 },
        { type: "backspace", count: 1 },
        { type: "text", text: "5" },
        { type: "text", text: "7" },
        { type: "key", name: "Return" },
      ]);
    } finally {
      await bar.unmount();
    }
  });

  it("sends one Backspace per press with nothing typed, including a held repeat", async () => {
    const bar = await renderBar();
    try {
      await bar.key("Backspace");
      expect(bar.onCommand.mock.calls).toEqual([[{ type: "backspace", count: 1 }]]);
      await bar.key("Backspace");
      await bar.key("Backspace");
      expect(bar.onCommand).toHaveBeenCalledTimes(3);
      await bar.key("a");
      expect(bar.onCommand).toHaveBeenCalledTimes(3);
      await bar.toggle();
      await bar.click("Control");
      await bar.key("Backspace");
      expect(bar.onCommand).toHaveBeenLastCalledWith({
        type: "key",
        name: "Backspace",
        control: true,
      });
    } finally {
      await bar.unmount();
    }
  });

  it("deletes typed text once when the key press comes before the change", async () => {
    const bar = await renderBar();
    try {
      await bar.type("ab");
      bar.onCommand.mockClear();
      bar.later(100);
      await bar.key("Backspace");
      await bar.key("Backspace");
      await bar.type("a");
      bar.later(100);
      await bar.key("Backspace");
      await bar.type("");
      bar.later(100);
      await bar.key("Backspace");
      expect(bar.onCommand.mock.calls).toEqual([
        [{ type: "backspace", count: 1 }],
        [{ type: "backspace", count: 1 }],
        [{ type: "backspace", count: 1 }],
      ]);
    } finally {
      await bar.unmount();
    }
  });

  it("counts a fast empty-field Backspace after an iOS deletion", async () => {
    const bar = await renderBar();
    try {
      await bar.type("a");
      bar.onCommand.mockClear();
      await bar.key("Backspace");
      await bar.type("");
      bar.later(10);
      await bar.key("Backspace");
      expect(bar.onCommand.mock.calls).toEqual([
        [{ type: "backspace", count: 1 }],
        [{ type: "backspace", count: 1 }],
      ]);
    } finally {
      await bar.unmount();
    }
  });

  it("deletes typed text once when the key press comes after the change", async () => {
    const bar = await renderBar();
    try {
      await bar.type("ab", "a");
      await bar.key("Backspace");
      await bar.type("");
      await bar.key("Backspace");
      expect(bar.onCommand.mock.calls).toEqual([
        [{ type: "text", text: "ab" }],
        [{ type: "backspace", count: 1 }],
        [{ type: "backspace", count: 1 }],
      ]);
      await bar.type("a");
      bar.onCommand.mockClear();
      await bar.type("");
      await bar.key("Backspace");
      expect(bar.onCommand.mock.calls).toEqual([[{ type: "backspace", count: 1 }]]);
      await bar.key("Backspace");
      expect(bar.onCommand).toHaveBeenCalledTimes(2);
      await bar.type("b");
      await bar.type("");
      bar.later(100);
      await bar.key("Backspace");
      expect(bar.onCommand).toHaveBeenCalledTimes(5);
    } finally {
      await bar.unmount();
    }
  });

  it("keeps the caret at the end and rewrites the changed suffix", async () => {
    const bar = await renderBar();
    try {
      await bar.type("482");
      bar.onCommand.mockClear();
      await bar.select(3);
      expect(input.setSelection).not.toHaveBeenCalled();
      await bar.select(1);
      expect(input.setSelection).toHaveBeenCalledWith(3, 3);
      await bar.select(0, 3);
      expect(input.setSelection).toHaveBeenLastCalledWith(3, 3);
      await bar.type("4182");
      await bar.type("41829");
      await bar.type("4182");
      expect(bar.onCommand.mock.calls).toEqual([
        [{ type: "backspace", count: 2 }],
        [{ type: "text", text: "182" }],
        [{ type: "text", text: "9" }],
        [{ type: "backspace", count: 1 }],
      ]);
      expect(input.setNativeProps).not.toHaveBeenCalled();
    } finally {
      await bar.unmount();
    }
  });

  it("still sends a Backspace whose selection arrives before its change", async () => {
    const bar = await renderBar();
    try {
      await bar.type("abc");
      bar.onCommand.mockClear();
      await bar.select(2);
      await bar.type("ab");
      expect(bar.onCommand.mock.calls).toEqual([[{ type: "backspace", count: 1 }]]);
      vi.mocked(input.setSelection).mockClear();
      await bar.select(2);
      expect(input.setSelection).not.toHaveBeenCalled();
      expect(input.setNativeProps).not.toHaveBeenCalled();
    } finally {
      await bar.unmount();
    }
  });

  it("closes for good when the screen starts closing", async () => {
    const bar = await renderBar();
    try {
      await bar.toggle();
      expect(input.focus).toHaveBeenCalledTimes(1);
      await bar.setActive(false);
      expect(input.blur).toHaveBeenCalledTimes(1);
      await act(async () => input.props.onBlur());
      expect(input.focus).toHaveBeenCalledTimes(1);
      expect(bar.isOpen()).toBe(false);

      await bar.toggle();
      await act(async () => input.props.onBlur());
      expect(input.focus).toHaveBeenCalledTimes(1);
      expect(bar.isOpen()).toBe(false);
      await bar.type("a", "");
      await bar.key("Backspace");
      await act(async () => input.props.onSubmitEditing());
      expect(bar.onCommand).not.toHaveBeenCalled();

      // A release that fails leaves the screen open; the keyboard stays closed until the toggle.
      await bar.setActive(true);
      expect(input.focus).toHaveBeenCalledTimes(1);
      await bar.toggle();
      expect(input.focus).toHaveBeenCalledTimes(2);
      expect(bar.isOpen()).toBe(true);
      await bar.type("b");
      expect(bar.onCommand).toHaveBeenLastCalledWith({ type: "text", text: "b" });
    } finally {
      await bar.unmount();
    }
  });

  it("pastes the phone's clipboard as text and nothing when it is empty", async () => {
    const bar = await renderBar();
    try {
      await bar.toggle();
      clipboard.text = "";
      await bar.click("Paste");
      expect(bar.onCommand).not.toHaveBeenCalled();
      // Both lines go as one paste; a typed line break would press Enter between them.
      clipboard.text = "안녕\nhi";
      await bar.click("Paste");
      expect(bar.onCommand.mock.calls).toEqual([[{ type: "paste", text: "안녕\nhi" }]]);
    } finally {
      await bar.unmount();
    }
  });

  it.each([
    ["the screen connected anew", true, "2"],
    ["control ended", false, "1"],
  ])("drops a paste when %s while the clipboard was read", async (_what, active, screen) => {
    const bar = await renderBar();
    const read = deferred();
    clipboard.text = "secret";
    clipboard.wait = read.promise;
    try {
      await bar.toggle();
      await bar.click("Paste");
      await bar.setActive(active, screen);
      await act(async () => read.resolve());
      expect(bar.onCommand).not.toHaveBeenCalled();
    } finally {
      clipboard.wait = undefined;
      await bar.unmount();
    }
  });

  it("drops a paste when the bar is gone before the clipboard was read", async () => {
    const bar = await renderBar();
    const read = deferred();
    clipboard.text = "secret";
    clipboard.wait = read.promise;
    try {
      await bar.toggle();
      await bar.click("Paste");
      await bar.unmount();
      await act(async () => read.resolve());
      expect(bar.onCommand).not.toHaveBeenCalled();
    } finally {
      clipboard.wait = undefined;
    }
  });

  it("takes focus back while the keyboard is on", async () => {
    const bar = await renderBar();
    try {
      await bar.toggle();
      expect(input.focus).toHaveBeenCalledTimes(1);
      await act(async () => input.props.onBlur());
      expect(input.focus).toHaveBeenCalledTimes(2);
      expect(bar.isOpen()).toBe(true);
      await bar.click("Tab");
      await bar.type("x");
      expect(input.focus).toHaveBeenCalledTimes(2);
    } finally {
      await bar.unmount();
    }
  });

  it("stays closed after the toggle or unmounting closes it, and stays up in the background", async () => {
    const bar = await renderBar();
    try {
      await bar.toggle();
      await bar.toggle();
      expect(input.blur).toHaveBeenCalledTimes(1);
      expect(input.focus).toHaveBeenCalledTimes(1);
      expect(bar.isOpen()).toBe(false);
      await act(async () => input.props.onBlur());
      expect(input.focus).toHaveBeenCalledTimes(1);

      await bar.toggle();
      await act(async () => input.appState?.("inactive"));
      await act(async () => input.appState?.("background"));
      await act(async () => input.appState?.("active"));
      expect(input.blur).toHaveBeenCalledTimes(1);
      expect(bar.isOpen()).toBe(true);

      const onBlur = input.props.onBlur;
      await bar.unmount();
      onBlur();
      expect(input.focus).toHaveBeenCalledTimes(2);
    } finally {
      await bar.unmount();
    }
  });
});
