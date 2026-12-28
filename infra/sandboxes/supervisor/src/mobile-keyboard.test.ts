import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  attachMobileKeyboard,
  attachTouchScreen,
  isTextCursor,
  isTouchBrowser,
  mobileInputChanges,
} from "../../computer/mobile-keyboard.js";
import { COMPUTER_IMAGE_CONTEXT_FILES } from "./computer-spec.js";

type TouchLike = { identifier: number; clientX: number; clientY: number };
type TouchEventLike = {
  changedTouches: TouchLike[];
  touches: TouchLike[];
  preventDefault: () => void;
  stopPropagation: () => void;
  defaultPrevented: boolean;
};

/** A noVNC cursor drawn from rows of `#` (opaque) and `.` (clear). */
function cursor(rows: string[], hotx: number, hoty: number) {
  const pixels = rows.join("").split("");
  return {
    rgbaPixels: pixels.flatMap((pixel) => [0, 0, 0, pixel === "#" ? 255 : 0]),
    w: rows[0]!.length,
    h: rows.length,
    hotx,
    hoty,
  };
}
const TEXT = cursor(
  ["..##.##..", ...Array.from({ length: 12 }, () => "....#...."), "..##.##.."],
  4,
  7,
);
const ARROW = cursor(
  Array.from({ length: 12 }, (_, row) => "#".repeat(Math.min(row + 1, 8)).padEnd(8, ".")),
  0,
  0,
);

/** A fake noVNC surface: a 200x100 canvas at (0,100) inside a 200x300 free area. */
function touchFixture() {
  // The surface's zoom transform moves both boxes, as a browser would.
  const style = { transform: "", transformOrigin: "" };
  const transform = (): [number, number, number] => {
    const match = style.transform.match(/translate\((.+)px, (.+)px\) scale\((.+)\)/);
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : [0, 0, 1];
  };
  const box = (top: number, height: number) => {
    const [x, y, zoom] = transform();
    const rect = { left: x, top: y + top * zoom, width: 200 * zoom, height: height * zoom };
    return { ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height };
  };
  const viewListeners = new Map<string, (event: unknown) => void>();
  const viewControls = {
    hidden: true,
    addEventListener: (type: string, listener: (event: unknown) => void) =>
      viewListeners.set(type, listener),
    removeEventListener: () => {},
  };
  const view = (action: string) =>
    viewListeners.get("click")?.({
      target: { closest: () => ({ dataset: { view: action } }) },
    });
  const listeners = new Map<string, (event: TouchEventLike) => void>();
  const mouseEvents: { type: string; clientX: number; clientY: number; button?: number }[] = [];
  const wheels: { clientX: number; clientY: number; deltaX: number; deltaY: number }[] = [];
  const overlay = {
    style: { display: "none" },
    events: [] as string[],
    dispatchEvent(event: { type: string }) {
      this.events.push(event.type);
      this.style.display = "none";
      return true;
    },
  };
  const canvas = {
    clientWidth: 200,
    // The desktop is shown at a third of its size, as on a phone.
    width: 600,
    getBoundingClientRect: () => box(100, 100),
    dispatchEvent: (event: {
      type: string;
      clientX: number;
      clientY: number;
      button?: number;
      deltaX?: number;
      deltaY?: number;
    }) => {
      if (event.type === "wheel") {
        const { clientX, clientY, deltaX = 0, deltaY = 0 } = event;
        wheels.push({ clientX, clientY, deltaX, deltaY });
        return true;
      }
      const { type, clientX, clientY, button } = event;
      mouseEvents.push({ type, clientX, clientY, ...(button ? { button } : {}) });
      if (event.type === "mousedown") overlay.style.display = "";
      return true;
    },
  };
  const surface = {
    addEventListener: (type: string, listener: (event: TouchEventLike) => void) =>
      listeners.set(type, listener),
    removeEventListener: () => {},
    querySelector: () => canvas,
    classList: { add: () => {}, remove: () => {} },
    style,
    clientWidth: 200,
    clientHeight: 300,
    getBoundingClientRect: () => box(0, 300),
  };
  const rfb = {
    viewOnly: false,
    showDotCursor: false,
    _cursorImage: ARROW as object,
    _screenSize: undefined as (() => { w: number; h: number }) | undefined,
  };
  const onTextField = vi.fn();
  // noVNC's mouse capture overlay is shown after a mousedown and must receive the mouseup.
  const documentTarget = {
    getElementById: (id: string) => (id === "noVNC_mouse_capture_elem" ? overlay : null),
  };
  const onThreeFingerTap = vi.fn();
  const detach = attachTouchScreen(rfb, {
    surface,
    viewControls,
    documentTarget,
    onTextField,
    onThreeFingerTap,
  });
  const touch = (
    type: string,
    identifier: number,
    clientX: number,
    clientY: number,
    others: TouchLike[] = [],
    batched: TouchLike[] = [],
    targetTouches?: TouchLike[],
  ) => {
    const changed = [{ identifier, clientX, clientY }, ...batched];
    const event: TouchEventLike = {
      ...(targetTouches ? { targetTouches } : {}),
      changedTouches: changed,
      touches: type === "touchend" || type === "touchcancel" ? others : [...changed, ...others],
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation: () => {},
    };
    listeners.get(type)?.(event);
    return event;
  };
  return {
    touch,
    canvas,
    view,
    viewControls,
    style,
    mouseEvents,
    wheels,
    overlay,
    rfb,
    onTextField,
    onThreeFingerTap,
    detach,
    mouseMove: (event: object) => listeners.get("mousemove")?.(event as TouchEventLike),
  };
}

function preventableEvent(target: unknown) {
  return {
    target,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
  };
}

function keyButton(name: string) {
  const attributes = new Map<string, string>([
    ["data-key", name],
    ["aria-pressed", "false"],
  ]);
  const classes = new Set<string>();
  return {
    getAttribute: (attr: string) => attributes.get(attr) ?? null,
    setAttribute: (attr: string, value: string) => attributes.set(attr, value),
    classList: {
      toggle: (className: string, on: boolean) => {
        if (on) classes.add(className);
        else classes.delete(className);
      },
    },
    classes,
  };
}

function keyboardFixture(
  overrides: {
    pasteText?: (text: string) => boolean;
    nativeKeys?: boolean;
    keyBar?: boolean;
    navigator?: { userAgent: string };
  } = {},
) {
  const inputListeners = new Map<string, (event: object) => void>();
  const rootListeners = new Map<string, (event: ReturnType<typeof preventableEvent>) => void>();
  const keyBarListeners = new Map<string, (event: object) => void>();
  const keys: Array<[number, string?, boolean?]> = [];
  const pasteButton = {};
  const buttons = overrides.keyBar
    ? ["Escape", "Tab", "Control", "ArrowLeft", "ArrowDown", "ArrowUp", "ArrowRight"].map(keyButton)
    : [];
  const keyBar = overrides.keyBar
    ? {
        hidden: true,
        contains: (target: unknown) => buttons.includes(target as (typeof buttons)[number]),
        addEventListener: (type: string, listener: (event: object) => void) =>
          keyBarListeners.set(type, listener),
        removeEventListener: () => {},
        querySelector: (selector: string) =>
          buttons.find((button) => selector.includes(`"${button.getAttribute("data-key")}"`)) ??
          null,
      }
    : undefined;
  const buttonClasses = new Set<string>();
  const buttonListeners = new Map<string, (event: object) => void>();
  const button = {
    hidden: true,
    parentElement: { contains: (target: unknown) => target === pasteButton },
    addEventListener: (type: string, listener: (event: object) => void) =>
      buttonListeners.set(type, listener),
    removeEventListener: () => {},
    setAttribute: () => {},
    classList: {
      toggle: (name: string, on: boolean) =>
        on ? buttonClasses.add(name) : buttonClasses.delete(name),
      remove: (name: string) => buttonClasses.delete(name),
      contains: (name: string) => buttonClasses.has(name),
    },
    classes: buttonClasses,
    listeners: buttonListeners,
    contains: () => false,
  };
  const inputAttributes = new Map([["aria-hidden", "true"]]);
  let inputValue = "";
  const input = {
    get value() {
      return inputValue;
    },
    set value(value: string) {
      inputValue = value;
      this.selectionStart = value.length;
      this.selectionEnd = value.length;
    },
    selectionStart: null as number | null,
    selectionEnd: null as number | null,
    attributes: inputAttributes,
    setAttribute: (name: string, value: string) => inputAttributes.set(name, value),
    removeAttribute: (name: string) => inputAttributes.delete(name),
    addEventListener: (type: string, listener: (event: object) => void) =>
      inputListeners.set(type, listener),
    removeEventListener: (type: string) => inputListeners.delete(type),
    focus: () => {},
    blur: () => {},
    setSelectionRange(start: number, end: number) {
      this.selectionStart = start;
      this.selectionEnd = end;
    },
  };
  const documentTarget = {
    activeElement: input as unknown,
    addEventListener: (type: string, listener: (event: object) => void) =>
      inputListeners.set(`document:${type}`, listener),
    removeEventListener: (type: string) => inputListeners.delete(`document:${type}`),
    documentElement: {
      style: { setProperty: () => {}, removeProperty: () => {} },
      classList: { toggle: () => {}, remove: () => {} },
      addEventListener: (
        type: string,
        listener: (event: ReturnType<typeof preventableEvent>) => void,
      ) => rootListeners.set(type, listener),
      removeEventListener: () => {},
    },
  };
  const rfb = {
    viewOnly: false,
    focusOnClick: true,
    sendKey: (keysym: number, code?: string, down?: boolean) => keys.push([keysym, code, down]),
  };
  let keyboard: Keyboard | undefined;
  class Keyboard {
    onkeyevent: ((keysym: number, code: string, down: boolean) => void) | null = null;
    constructor() {
      keyboard = this;
    }
    grab() {}
    ungrab() {}
  }
  const pasteText = overrides.pasteText;
  const windowTarget: {
    __rakazoNativeKeys: boolean;
    rakazoComputerKeyboard?: {
      run: (command: {
        type: string;
        name?: string;
        text?: string;
        control?: boolean;
        count?: number;
      }) => void;
      paste: (text: string) => void;
      field: (isText: boolean) => void;
      toggle: () => void;
    };
    ReactNativeWebView?: { postMessage: (message: string) => void };
    navigator?: { userAgent: string };
  } = { __rakazoNativeKeys: overrides.nativeKeys === true, navigator: overrides.navigator };
  const detach = attachMobileKeyboard(rfb, {
    button,
    input,
    keyBar,
    Keyboard,
    backspaceKeysym: 0xff08,
    lookupKeysym: (codePoint: number) => codePoint,
    documentTarget,
    windowTarget,
    pasteText,
  });
  return {
    input,
    inputListeners,
    keys,
    pasteText,
    rootListeners,
    pasteButton,
    documentTarget,
    button,
    keyBar,
    keyBarListeners,
    buttons,
    keyboard,
    windowTarget,
    detach,
  };
}

describe("mobile computer keyboard", () => {
  it("translates inserted and deleted text", () => {
    expect(mobileInputChanges("___", "___a", 4)).toEqual({
      backspaces: 0,
      text: "a",
    });
    expect(mobileInputChanges("___", "hi___", 2)).toEqual({
      backspaces: 0,
      text: "hi",
    });
    expect(mobileInputChanges("___a", "___", 3)).toEqual({
      backspaces: 1,
      text: "",
    });
  });

  it("ignores an unchanged suffix after an edit at a moved caret", () => {
    expect(mobileInputChanges("___hello", "___hexllo", 6)).toEqual({ backspaces: 0, text: "x" });
    expect(mobileInputChanges("___hello", "___hllo", 4)).toEqual({ backspaces: 1, text: "" });
    expect(mobileInputChanges("___😀ok", "___😁ok", 5)).toEqual({ backspaces: 1, text: "😁" });
    expect(mobileInputChanges("___", "____", 2)).toEqual({ backspaces: 0, text: "_" });
    expect(mobileInputChanges("___", "___a", null)).toEqual({ backspaces: 0, text: "a" });
  });

  it("returns a moved caret or selected range to the end without sending keys", () => {
    const { input, inputListeners, keys, detach } = keyboardFixture();
    for (const [start, end] of [
      [96, 96],
      [90, 95],
      [99, 99],
    ] as const) {
      input.setSelectionRange(start, end);
      inputListeners.get("document:selectionchange")?.({});
      expect([input.selectionStart, input.selectionEnd]).toEqual([99, 99]);
    }
    expect(keys).toEqual([]);
    detach();
    expect(inputListeners.has("document:selectionchange")).toBe(false);
  });

  it("leaves selections alone while another field is focused or an IME is composing", () => {
    const { input, inputListeners, documentTarget, keys } = keyboardFixture();
    documentTarget.activeElement = {};
    input.setSelectionRange(96, 96);
    inputListeners.get("document:selectionchange")?.({});
    expect(input.selectionStart).toBe(96);
    documentTarget.activeElement = input;
    inputListeners.get("compositionstart")?.({});
    inputListeners.get("document:selectionchange")?.({});
    expect(input.selectionStart).toBe(96);
    inputListeners.get("compositionend")?.({});
    inputListeners.get("document:selectionchange")?.({});
    expect(input.selectionStart).toBe(99);
    expect(keys).toEqual([]);
  });

  it("sends only the edit when input arrives before the caret correction, then keeps typing", () => {
    const { input, inputListeners, keys } = keyboardFixture();
    const seed = input.value;
    input.value = `${seed.slice(0, 96)}x___`;
    input.setSelectionRange(97, 97);
    inputListeners.get("input")?.({ target: input, inputType: "insertText" });
    expect(keys).toEqual([[120, undefined, undefined]]);
    expect(input.value).toBe(`${seed}x`);
    expect([input.selectionStart, input.selectionEnd]).toEqual([100, 100]);
    input.value += "y";
    input.setSelectionRange(101, 101);
    inputListeners.get("input")?.({ target: input, inputType: "insertText" });
    expect(keys).toEqual([
      [120, undefined, undefined],
      [121, undefined, undefined],
    ]);
    input.value = input.value.slice(0, -1);
    input.setSelectionRange(100, 100);
    inputListeners.get("input")?.({ target: input, inputType: "deleteContentBackward" });
    expect(keys.at(-1)).toEqual([0xff08, "Backspace", undefined]);
  });

  it("moves a middle deletion to the remote end without retyping its suffix", () => {
    const { input, inputListeners, keys } = keyboardFixture();
    const seed = input.value;
    input.value += "hello";
    inputListeners.get("input")?.({ target: input, inputType: "insertText" });
    keys.length = 0;
    input.value = `${seed}hllo`;
    input.setSelectionRange(seed.length + 1, seed.length + 1);
    inputListeners.get("input")?.({ target: input, inputType: "deleteContentBackward" });
    expect(keys).toEqual([[0xff08, "Backspace", undefined]]);
    expect(input.value).toBe(`${seed}hell`);
    expect(input.selectionStart).toBe(input.value.length);
  });

  it("replaces an emoji at a moved caret and preserves code points in the next deletion", () => {
    const { input, inputListeners, keys } = keyboardFixture();
    const seed = input.value;
    input.value += "😀ok";
    inputListeners.get("input")?.({ target: input, inputType: "insertText" });
    keys.length = 0;
    input.value = `${seed}😁ok`;
    input.setSelectionRange(seed.length + 2, seed.length + 2);
    inputListeners.get("input")?.({ target: input, inputType: "insertText" });
    expect(keys).toEqual([
      [0xff08, "Backspace", undefined],
      [0x1f601, undefined, undefined],
    ]);
    expect(input.value).toBe(`${seed}😀o😁`);
    input.value = `${seed}😀o`;
    inputListeners.get("input")?.({ target: input, inputType: "deleteContentBackward" });
    expect(keys.at(-1)).toEqual([0xff08, "Backspace", undefined]);
    expect(keys).toHaveLength(3);
  });

  it("does not move the caret during composing input, then aligns it when composition ends", () => {
    const { input, inputListeners, keys } = keyboardFixture();
    const seed = input.value;
    inputListeners.get("compositionstart")?.({});
    input.value = `${seed.slice(1)}か_`;
    input.setSelectionRange(seed.length, seed.length);
    inputListeners.get("input")?.({ target: input, isComposing: true });
    inputListeners.get("document:selectionchange")?.({});
    expect(input.value).toBe(`${seed.slice(1)}か_`);
    expect(input.selectionStart).toBe(seed.length);
    inputListeners.get("compositionend")?.({});
    expect(input.value).toBe(`${seed}か`);
    expect(input.selectionStart).toBe(input.value.length);
    input.value = seed;
    inputListeners.get("input")?.({ target: input, inputType: "deleteContentBackward" });
    expect(keys).toEqual([
      [0x304b, undefined, undefined],
      [0xff08, "Backspace", undefined],
    ]);
  });

  it("replaces corrected text instead of duplicating it", () => {
    expect(mobileInputChanges("___teh", "___the", 6)).toEqual({
      backspaces: 2,
      text: "he",
    });
  });

  it("counts an emoji as one Backspace and keeps a replaced emoji whole", () => {
    expect(mobileInputChanges("___😀", "___", 3)).toEqual({
      backspaces: 1,
      text: "",
    });
    expect(mobileInputChanges("___ab😀", "___ab")).toEqual({
      backspaces: 1,
      text: "",
    });
    expect(mobileInputChanges("___😀", "___😁", 5)).toEqual({
      backspaces: 1,
      text: "😁",
    });
    expect(mobileInputChanges("___a😀", "___a😁")).toEqual({
      backspaces: 1,
      text: "😁",
    });
    expect(mobileInputChanges("___", "___😀")).toEqual({
      backspaces: 0,
      text: "😀",
    });
  });

  it("only enables the control in touch browsers", () => {
    expect(isTouchBrowser({ maxTouchPoints: 1 }, {})).toBe(true);
    expect(isTouchBrowser({ maxTouchPoints: 0 }, { ontouchstart: null })).toBe(true);
    expect(isTouchBrowser({ maxTouchPoints: 0 }, {})).toBe(false);
  });

  it("ships and initializes the keyboard bridge in the computer image", () => {
    const root = path.resolve(import.meta.dirname, "../../computer");
    const dockerfile = readFileSync(path.join(root, "Dockerfile"), "utf8");
    const embed = readFileSync(path.join(root, "embed.html"), "utf8");
    const start = readFileSync(path.join(root, "start.sh"), "utf8");
    expect(dockerfile).toMatch(/mobile-keyboard\.js/);
    expect(embed).toMatch(/attachMobileKeyboard/);
    expect(embed).toMatch(/mobile-keyboard-input/);
    expect(embed).toMatch(/aria-label="Remote computer keyboard input"\s+aria-hidden="true"/);
    expect(embed).toMatch(/attachMobilePaste/);
    expect(embed).toMatch(/mobile-paste/);
    expect(embed).toMatch(/attachTouchScreen/);
    expect(embed).toMatch(/mobile-keyboard-open #screen/);
    expect(embed).toMatch(/mobile-key-bar/);
    expect(embed).toMatch(/data-key="Escape"/);
    expect(embed).toMatch(/__rakazoNativeKeys/);
    expect(embed).toMatch(/--mobile-visual-height/);
    const keyboard = readFileSync(path.join(root, "mobile-keyboard.js"), "utf8");
    expect(keyboard).toMatch(/rakazoComputerKeyboard/);
    expect(keyboard).toMatch(/__rakazoNativeKeys/);
    expect(start).toMatch(/mobile-keyboard\.js/);
    expect(COMPUTER_IMAGE_CONTEXT_FILES).toContain("mobile-keyboard.js");
  });

  it("exposes the hidden keyboard field to screen readers only while it is open", () => {
    const { input, inputListeners } = keyboardFixture();
    expect(input.attributes.get("aria-hidden")).toBe("true");
    inputListeners.get("focus")?.({});
    expect(input.attributes.has("aria-hidden")).toBe(false);
    inputListeners.get("blur")?.({});
    expect(input.attributes.get("aria-hidden")).toBe("true");
  });

  it("pastes host clipboard text instead of typing an insertFromPaste", () => {
    const { input, inputListeners, keys, pasteText } = keyboardFixture({
      pasteText: vi.fn(() => true),
    });
    const seed = input.value;
    input.value = `${seed}from-phone`;
    inputListeners.get("input")?.({
      target: input,
      inputType: "insertFromPaste",
    });
    expect(pasteText).toHaveBeenCalledWith("from-phone");
    expect(keys).toEqual([]);
    expect(input.value).toBe(seed);
  });

  it("pastes what the native app hands over whole, without pressing Enter", () => {
    const { keys, pasteText, windowTarget } = keyboardFixture({
      nativeKeys: true,
      pasteText: vi.fn(() => true),
    });
    windowTarget.rakazoComputerKeyboard?.paste("첫 줄\n둘째 줄");
    expect(pasteText).toHaveBeenCalledWith("첫 줄\n둘째 줄");
    expect(keys).toEqual([]);
  });

  it("forwards typed text, Enter, and special keys through the native bridge", () => {
    const { input, inputListeners, keys, windowTarget, detach } = keyboardFixture();
    const seed = input.value;
    input.value = `${seed}a\n`;
    inputListeners.get("input")?.({ target: input, inputType: "insertText" });
    expect(keys).toEqual([
      [97, undefined, undefined],
      [0xff0d, "Enter", undefined],
    ]);
    windowTarget.rakazoComputerKeyboard?.run({ type: "key", name: "Escape" });
    windowTarget.rakazoComputerKeyboard?.run({ type: "key", name: "Tab" });
    windowTarget.rakazoComputerKeyboard?.run({ type: "key", name: "ArrowUp" });
    windowTarget.rakazoComputerKeyboard?.run({ type: "char", text: "c", control: true });
    expect(keys.slice(2)).toEqual([
      [0xff1b, "Escape", undefined],
      [0xff09, "Tab", undefined],
      [0xff52, "ArrowUp", undefined],
      [0xffe3, "ControlLeft", true],
      [99, undefined, true],
      [99, undefined, false],
      [0xffe3, "ControlLeft", false],
    ]);
    detach();
    expect(windowTarget.rakazoComputerKeyboard).toBeUndefined();
  });

  it("sends one Backspace for a deleted emoji and the whole new emoji for a replaced one", () => {
    const { input, inputListeners, keys } = keyboardFixture();
    const seed = input.value;
    input.value = `${seed}😀`;
    inputListeners.get("input")?.({ target: input, inputType: "insertText" });
    input.value = seed;
    inputListeners.get("input")?.({ target: input, inputType: "deleteContentBackward" });
    input.value = `${seed}😀`;
    inputListeners.get("input")?.({ target: input, inputType: "insertText" });
    input.value = `${seed}😁`;
    inputListeners.get("input")?.({ target: input, inputType: "insertText" });
    expect(keys).toEqual([
      [0x1f600, undefined, undefined],
      [0xff08, "Backspace", undefined],
      [0x1f600, undefined, undefined],
      [0xff08, "Backspace", undefined],
      [0x1f601, undefined, undefined],
    ]);
  });

  it("keeps the in-page keyboard hidden when the native app supplies keys", () => {
    const { button, keyBar, keys, windowTarget } = keyboardFixture({
      nativeKeys: true,
      keyBar: true,
    });
    expect(button.hidden).toBe(true);
    expect(keyBar?.hidden).toBe(true);
    windowTarget.rakazoComputerKeyboard?.run({ type: "key", name: "ArrowLeft" });
    expect(keys).toEqual([[0xff51, "ArrowLeft", undefined]]);
  });

  it("opens the page's keyboard for a tapped text field and closes it after a tap elsewhere", () => {
    const { documentTarget, input, inputListeners, windowTarget, detach } = keyboardFixture();
    input.focus = vi.fn(() => {
      documentTarget.activeElement = input;
    });
    input.blur = vi.fn(() => {
      documentTarget.activeElement = null;
      inputListeners.get("blur")?.({});
    });
    documentTarget.activeElement = null;
    const { field } = windowTarget.rakazoComputerKeyboard!;
    field(false);
    expect(input.blur).not.toHaveBeenCalled();
    field(true);
    expect(input.focus).toHaveBeenCalledTimes(1);
    field(false);
    expect(input.blur).toHaveBeenCalledTimes(1);
    // A keyboard the person opened with its button stays.
    documentTarget.activeElement = input;
    field(false);
    expect(input.blur).toHaveBeenCalledTimes(1);
    detach();
  });

  it("offers its button on iOS, where only a touch on it can open the keyboard", () => {
    const { button, documentTarget, input, inputListeners, windowTarget, detach } = keyboardFixture(
      {
        navigator: { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)" },
      },
    );
    documentTarget.activeElement = null;
    input.focus = vi.fn(() => {
      documentTarget.activeElement = input;
      inputListeners.get("focus")?.({});
    });
    input.blur = vi.fn(() => {
      documentTarget.activeElement = null;
      inputListeners.get("blur")?.({});
    });
    const { field, toggle } = windowTarget.rakazoComputerKeyboard!;
    field(true);
    expect(input.focus).not.toHaveBeenCalled();
    expect(button.classes.has("wanted")).toBe(true);
    field(false);
    expect(button.classes.has("wanted")).toBe(false);
    field(true);
    button.listeners.get("touchend")?.({});
    expect(input.focus).toHaveBeenCalledTimes(1);
    expect(button.classes.has("wanted")).toBe(false);
    // The button is gone while the keyboard is up, so a tap elsewhere is what closes it.
    field(false);
    expect(input.blur).toHaveBeenCalledTimes(1);

    // One opened with three fingers, such as for Esc, stays until three fingers close it.
    toggle();
    field(false);
    expect(input.blur).toHaveBeenCalledTimes(1);
    toggle();
    expect(input.blur).toHaveBeenCalledTimes(2);
    detach();
  });

  it("tells the native app about a tapped text field instead of opening its own keyboard", () => {
    const { documentTarget, input, windowTarget, detach } = keyboardFixture({ nativeKeys: true });
    documentTarget.activeElement = null;
    input.focus = vi.fn();
    const postMessage = vi.fn();
    windowTarget.ReactNativeWebView = { postMessage };
    windowTarget.rakazoComputerKeyboard!.field(true);
    windowTarget.rakazoComputerKeyboard!.field(false);
    expect(postMessage.mock.calls).toEqual([
      ['{"rakazoScreen":"text-field"}'],
      ['{"rakazoScreen":"no-text-field"}'],
    ]);
    expect(input.focus).not.toHaveBeenCalled();
    detach();
  });

  it("latches Ctrl on the key bar until the next key", () => {
    const { keys, keyBarListeners, buttons, input, inputListeners } = keyboardFixture({
      keyBar: true,
    });
    const control = buttons.find((item) => item.getAttribute("data-key") === "Control");
    keyBarListeners.get("click")?.({
      target: control,
      preventDefault() {},
    });
    expect(control?.getAttribute("aria-pressed")).toBe("true");
    const seed = input.value;
    input.value = `${seed}c`;
    inputListeners.get("input")?.({ target: input, inputType: "insertText" });
    expect(keys).toEqual([
      [0xffe3, "ControlLeft", true],
      [99, undefined, true],
      [99, undefined, false],
      [0xffe3, "ControlLeft", false],
    ]);
    expect(control?.getAttribute("aria-pressed")).toBe("false");
    keyBarListeners.get("click")?.({
      target: buttons.find((item) => item.getAttribute("data-key") === "Escape"),
      preventDefault() {},
    });
    expect(keys.at(-1)).toEqual([0xff1b, "Escape", undefined]);
  });

  it("holds a latched Ctrl around a key that noVNC sends on keydown, then clears it", () => {
    const { keys, keyBarListeners, buttons, input, inputListeners, keyboard } = keyboardFixture({
      keyBar: true,
    });
    const control = buttons.find((item) => item.getAttribute("data-key") === "Control");
    keyBarListeners.get("click")?.({ target: control, preventDefault() {} });
    keyboard?.onkeyevent?.(0xff0d, "Enter", true);
    keyboard?.onkeyevent?.(0xff0d, "Enter", false);
    expect(keys).toEqual([
      [0xffe3, "ControlLeft", true],
      [0xff0d, "Enter", true],
      [0xff0d, "Enter", false],
      [0xffe3, "ControlLeft", false],
    ]);
    expect(control?.getAttribute("aria-pressed")).toBe("false");
    const seed = input.value;
    input.value = `${seed}a`;
    inputListeners.get("input")?.({ target: input, inputType: "insertText" });
    expect(keys.slice(4)).toEqual([[97, undefined, undefined]]);
  });

  it("keeps a latched Ctrl through a modifier keydown until the next other key", () => {
    const { keys, keyBarListeners, buttons, keyboard } = keyboardFixture({ keyBar: true });
    const control = buttons.find((item) => item.getAttribute("data-key") === "Control");
    keyBarListeners.get("click")?.({ target: control, preventDefault() {} });
    keyboard?.onkeyevent?.(0xffe1, "ShiftLeft", true);
    keyboard?.onkeyevent?.(0xffe1, "ShiftLeft", false);
    expect(control?.getAttribute("aria-pressed")).toBe("true");
    expect(keys).toEqual([
      [0xffe1, "ShiftLeft", true],
      [0xffe1, "ShiftLeft", false],
    ]);
  });

  it("releases a Ctrl held for a keydown when the keyboard loses focus", () => {
    const { keys, keyBarListeners, buttons, keyboard, inputListeners } = keyboardFixture({
      keyBar: true,
    });
    const control = buttons.find((item) => item.getAttribute("data-key") === "Control");
    keyBarListeners.get("click")?.({ target: control, preventDefault() {} });
    keyboard?.onkeyevent?.(0xff0d, "Enter", true);
    inputListeners.get("blur")?.({});
    expect(keys).toEqual([
      [0xffe3, "ControlLeft", true],
      [0xff0d, "Enter", true],
      [0xffe3, "ControlLeft", false],
    ]);
    keyboard?.onkeyevent?.(0xff0d, "Enter", false);
    expect(keys.slice(3)).toEqual([[0xff0d, "Enter", false]]);
  });

  it("applies a latched Ctrl to a Backspace found by a deleting input", () => {
    const { keys, keyBarListeners, buttons, input, inputListeners } = keyboardFixture({
      keyBar: true,
    });
    const control = buttons.find((item) => item.getAttribute("data-key") === "Control");
    keyBarListeners.get("click")?.({ target: control, preventDefault() {} });
    input.value = input.value.slice(0, -1);
    inputListeners.get("input")?.({ target: input, inputType: "deleteContentBackward" });
    expect(keys).toEqual([
      [0xffe3, "ControlLeft", true],
      [0xff08, "Backspace", true],
      [0xff08, "Backspace", false],
      [0xffe3, "ControlLeft", false],
    ]);
    expect(control?.getAttribute("aria-pressed")).toBe("false");
  });

  it("lets sibling chrome controls receive taps while the keyboard is open", () => {
    const { rootListeners, pasteButton, documentTarget, input } = keyboardFixture();
    documentTarget.activeElement = input;
    const pasteTap = preventableEvent(pasteButton);
    rootListeners.get("pointerdown")?.(pasteTap);
    expect(pasteTap.defaultPrevented).toBe(false);
    const screenTap = preventableEvent({});
    rootListeners.get("pointerdown")?.(screenTap);
    expect(screenTap.defaultPrevented).toBe(true);
  });
});

describe("touches on the computer's screen", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    const fake = class {
      constructor(type: string, init: object) {
        Object.assign(this, init, { type });
      }
    };
    vi.stubGlobal("MouseEvent", fake);
    vi.stubGlobal("WheelEvent", fake);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  type Fixture = ReturnType<typeof touchFixture>;
  const tapAt = (fixture: Fixture, x: number, y: number) => {
    fixture.touch("touchstart", 1, x, y);
    fixture.touch("touchend", 1, x, y);
  };
  const drag = (fixture: Fixture, from: [number, number], to: [number, number]) => {
    fixture.touch("touchstart", 1, ...from);
    fixture.touch("touchmove", 1, ...to);
    fixture.touch("touchend", 1, ...to);
  };
  /** Two fingers side by side, `from` and then `to` pixels from the middle at (100, 150). */
  const pinch = (fixture: Fixture, from: number, to: number) => {
    const finger = (identifier: number, clientX: number) => ({ identifier, clientX, clientY: 150 });
    fixture.touch("touchstart", 1, 100 - from, 150);
    fixture.touch("touchstart", 2, 100 + from, 150, [finger(1, 100 - from)]);
    fixture.touch("touchmove", 1, 100 - to, 150, [finger(2, 100 + to)]);
    fixture.touch("touchend", 1, 100 - to, 150, [finger(2, 100 + to)]);
    fixture.touch("touchend", 2, 100 + to, 150);
  };
  const presses = (fixture: Fixture) =>
    fixture.mouseEvents.filter((event) => event.type === "mousedown");

  it("clicks what a tap touches, through noVNC's capture overlay", () => {
    const fixture = touchFixture();
    expect(fixture.touch("touchstart", 1, 40, 120).defaultPrevented).toBe(true);
    // A fingertip never holds perfectly still.
    fixture.touch("touchmove", 1, 44, 123);
    expect(fixture.touch("touchend", 1, 44, 123).defaultPrevented).toBe(true);
    expect(fixture.mouseEvents).toEqual([
      { type: "mousemove", clientX: 40, clientY: 120 },
      { type: "mousedown", clientX: 40, clientY: 120 },
    ]);
    expect(fixture.overlay.events).toEqual(["mouseup"]);
    expect(fixture.overlay.style.display).toBe("none");
  });

  it("ignores taps beside the desktop and canceled ones", () => {
    const fixture = touchFixture();
    tapAt(fixture, 40, 280);
    fixture.touch("touchstart", 1, 40, 120);
    fixture.touch("touchcancel", 1, 40, 120);
    expect(fixture.mouseEvents).toEqual([]);
  });

  it("keeps the second tap of a double click on the first one's spot", () => {
    const fixture = touchFixture();
    tapAt(fixture, 60, 150);
    tapAt(fixture, 66, 150);
    expect(presses(fixture).map((event) => event.clientX)).toEqual([60, 60]);
    tapAt(fixture, 140, 150);
    expect(presses(fixture).at(-1)?.clientX).toBe(140);
  });

  it("clicks the same spot twice when the first tap zoomed in on a text field", () => {
    // The field moves from 80 to the middle; the second tap follows it there or stays put.
    for (const second of [60, 100]) {
      const fixture = touchFixture();
      tapAt(fixture, 60, 150);
      fixture.rfb._cursorImage = TEXT;
      vi.advanceTimersByTime(60);
      expect(fixture.style.transform).toBe("translate(-20px, -150px) scale(2)");
      tapAt(fixture, second, 150);
      // What noVNC is told, back on the unzoomed desktop.
      const desktopX = presses(fixture).map(({ clientX }, index) => clientX - (index ? -20 : 0));
      expect(desktopX).toEqual([60, 60]);
    }
  });

  it("keeps the desktop in view, scrolling the page past its own edge and not the band's", () => {
    const fixture = touchFixture();
    // Four times as large, the 100px desktop is taller than its 300px surface.
    pinch(fixture, 10, 40);
    drag(fixture, [100, 290], [100, 10]);
    drag(fixture, [100, 290], [100, 10]);
    const bounds = fixture.canvas.getBoundingClientRect();
    expect(bounds.bottom).toBe(300);
    expect(fixture.wheels.length).toBeGreaterThan(0);
  });

  it("scrolls by whole steps while the canvas has no width yet", () => {
    const fixture = touchFixture();
    fixture.canvas.clientWidth = 0;
    drag(fixture, [100, 190], [100, 105]);
    expect(fixture.wheels).toEqual([]);
  });

  it("opens the keyboard for a three-finger tap, not for a swipe", () => {
    const fixture = touchFixture();
    const at = (identifier: number, clientX: number) => ({ identifier, clientX, clientY: 150 });
    const three = (move: boolean) => {
      fixture.touch("touchstart", 1, 60, 150);
      fixture.touch("touchstart", 2, 100, 150, [at(1, 60)]);
      fixture.touch("touchstart", 3, 140, 150, [at(1, 60), at(2, 100)]);
      if (move) fixture.touch("touchmove", 3, 140, 90, [at(1, 60), at(2, 100)]);
      fixture.touch("touchend", 3, 140, 150, [at(1, 60), at(2, 100)]);
      fixture.touch("touchend", 2, 100, 150, [at(1, 60)]);
      fixture.touch("touchend", 1, 60, 150);
    };
    three(true);
    expect(fixture.onThreeFingerTap).not.toHaveBeenCalled();
    three(false);
    expect(fixture.onThreeFingerTap).toHaveBeenCalledTimes(1);
    expect(presses(fixture)).toEqual([]);
    expect(fixture.style.transform).toBe("");
  });

  it("knows a three-finger tap whose fingers arrive in one event", () => {
    const at = (identifier: number, clientX: number) => ({ identifier, clientX, clientY: 150 });
    const fixture = touchFixture();
    fixture.touch("touchstart", 1, 60, 150, [], [at(2, 100), at(3, 140)]);
    fixture.touch("touchend", 1, 60, 150, [], [at(2, 100), at(3, 140)]);
    expect(fixture.onThreeFingerTap).toHaveBeenCalledTimes(1);
    fixture.touch("touchstart", 1, 60, 150);
    fixture.touch("touchstart", 2, 100, 150, [at(1, 60)], [at(3, 140)]);
    fixture.touch("touchend", 1, 60, 150, [], [at(2, 100), at(3, 140)]);
    expect(fixture.onThreeFingerTap).toHaveBeenCalledTimes(2);
    expect(presses(fixture)).toEqual([]);
  });

  it("clicks what is under the finger after the view was moved, however soon", () => {
    const fixture = touchFixture();
    pinch(fixture, 10, 20);
    tapAt(fixture, 100, 150);
    drag(fixture, [100, 150], [60, 150]);
    tapAt(fixture, 100, 150);
    const [first, second] = presses(fixture).map(({ clientX }) => clientX);
    // The view went 40px to the left at twice the size: 20px further on the desktop, on a canvas
    // whose left edge moved 40px.
    expect(second).toBe((first ?? 0) - 20);
  });

  it("takes back a two-finger tap when the finger left over moves away or it misses the desktop", () => {
    const fixture = touchFixture();
    const two = (y: number, end: number) => {
      fixture.touch("touchstart", 1, 80, y);
      fixture.touch("touchstart", 2, 120, y, [{ identifier: 1, clientX: 80, clientY: y }]);
      fixture.touch("touchend", 2, 120, y, [{ identifier: 1, clientX: 80, clientY: y }]);
      fixture.touch("touchmove", 1, 80, end);
      fixture.touch("touchend", 1, 80, end);
    };
    two(150, 20);
    two(280, 280);
    expect(presses(fixture)).toEqual([]);
    two(150, 150);
    expect(presses(fixture)).toHaveLength(1);
  });

  it("scrolls what is under a dragged finger, about as far as it moves", () => {
    const fixture = touchFixture();
    // The desktop is shown at a third of its size, so 40px here is one 120px wheel step there.
    drag(fixture, [100, 190], [100, 105]);
    expect(fixture.wheels).toEqual([
      { clientX: 100, clientY: 190, deltaX: 0, deltaY: 50 },
      { clientX: 100, clientY: 190, deltaX: 0, deltaY: 50 },
    ]);
    drag(fixture, [100, 150], [145, 150]);
    expect(fixture.wheels.at(-1)).toMatchObject({ deltaX: -50, deltaY: 0 });
    expect(presses(fixture)).toEqual([]);
  });

  it("right-clicks for a held finger and for a two-finger tap", () => {
    const fixture = touchFixture();
    fixture.touch("touchstart", 1, 60, 150);
    vi.advanceTimersByTime(500);
    fixture.touch("touchend", 1, 60, 150);
    expect(presses(fixture)).toEqual([{ type: "mousedown", clientX: 60, clientY: 150, button: 2 }]);
    pinch(fixture, 20, 22);
    expect(presses(fixture)).toHaveLength(2);
    expect(presses(fixture)[1]).toEqual({
      type: "mousedown",
      clientX: 100,
      clientY: 150,
      button: 2,
    });
    expect(fixture.style.transform).toBe("");
  });

  it("drags what a finger holds before it moves", () => {
    const fixture = touchFixture();
    fixture.touch("touchstart", 1, 60, 150);
    vi.advanceTimersByTime(500);
    fixture.touch("touchmove", 1, 90, 160);
    fixture.touch("touchend", 1, 90, 160);
    expect(fixture.mouseEvents).toEqual([
      { type: "mousemove", clientX: 60, clientY: 150 },
      { type: "mousedown", clientX: 60, clientY: 150 },
      { type: "mousemove", clientX: 90, clientY: 160 },
    ]);
    expect(fixture.overlay.events).toEqual(["mouseup"]);
    expect(fixture.wheels).toEqual([]);
  });

  it("lets go of a held button when a second finger interrupts the drag", () => {
    const fixture = touchFixture();
    fixture.touch("touchstart", 1, 60, 150);
    vi.advanceTimersByTime(500);
    fixture.touch("touchmove", 1, 90, 160);
    fixture.touch("touchstart", 2, 20, 150, [{ identifier: 1, clientX: 90, clientY: 160 }]);
    expect(fixture.overlay.events).toEqual(["mouseup"]);
  });

  it("zooms with two fingers, clicking and moving in the zoomed view, never past full size", () => {
    const fixture = touchFixture();
    pinch(fixture, 25, 50);
    expect(fixture.style.transform).toBe("translate(-100px, -150px) scale(2)");
    // noVNC gets the point it would see without the zoom.
    tapAt(fixture, 100, 150);
    expect(presses(fixture)).toEqual([{ type: "mousedown", clientX: 0, clientY: 100 }]);
    // A drag moves the zoomed view, and scrolls the page only once the view is at its edge.
    drag(fixture, [100, 150], [140, 150]);
    expect(fixture.style.transform).toBe("translate(-60px, -150px) scale(2)");
    expect(fixture.wheels).toEqual([]);
    drag(fixture, [20, 150], [170, 150]);
    expect(fixture.style.transform).toBe("translate(0px, -150px) scale(2)");
    expect(fixture.wheels).toHaveLength(1);
    pinch(fixture, 50, 10);
    expect(fixture.style.transform).toBe("");
  });

  it("neither clicks nor scrolls with the finger left over from a pinch", () => {
    const fixture = touchFixture();
    fixture.touch("touchstart", 1, 80, 150);
    fixture.touch("touchstart", 2, 120, 150, [{ identifier: 1, clientX: 80, clientY: 150 }]);
    fixture.touch("touchmove", 2, 160, 150, [{ identifier: 1, clientX: 80, clientY: 150 }]);
    fixture.touch("touchend", 2, 160, 150, [{ identifier: 1, clientX: 80, clientY: 150 }]);
    fixture.touch("touchmove", 1, 80, 40);
    fixture.touch("touchend", 1, 80, 40);
    expect(presses(fixture)).toEqual([]);
    expect(fixture.wheels).toEqual([]);
  });

  it("starts a fresh gesture when a previous touch never reported its end", () => {
    const fixture = touchFixture();
    fixture.touch("touchstart", 7, 20, 150);
    fixture.touch("touchmove", 7, 60, 150);
    tapAt(fixture, 90, 150);
    expect(presses(fixture)).toEqual([{ type: "mousedown", clientX: 90, clientY: 150 }]);
  });

  it("offers zoom and scroll as buttons for people who cannot make the gestures", () => {
    const fixture = touchFixture();
    expect(fixture.viewControls.hidden).toBe(false);
    fixture.view("zoom-in");
    expect(fixture.style.transform).toBe("translate(-50px, -75px) scale(1.5)");
    fixture.view("zoom-out");
    expect(fixture.style.transform).toBe("");
    fixture.view("scroll-down");
    expect(fixture.wheels.map((wheel) => wheel.deltaY)).toEqual([50, 50, 50]);
    fixture.detach();
    expect(fixture.viewControls.hidden).toBe(true);
  });

  it("gives a moving mouse the whole desktop back, but not a still browser move", () => {
    const fixture = touchFixture();
    fixture.view("zoom-in");
    const zoomed = fixture.style.transform;
    fixture.mouseMove({ isTrusted: true, movementX: 0, movementY: 0 });
    fixture.mouseMove({ isTrusted: false, movementX: 4, movementY: 2 });
    expect(fixture.style.transform).toBe(zoomed);
    fixture.mouseMove({ isTrusted: true, movementX: 4, movementY: 2 });
    expect(fixture.style.transform).toBe("");
  });

  it("gives noVNC the surface's size without the zoom", () => {
    const fixture = touchFixture();
    fixture.view("zoom-in");
    expect(fixture.rfb._screenSize?.()).toEqual({ w: 200, h: 300 });
    fixture.detach();
    expect(fixture.rfb._screenSize).toBeUndefined();
  });

  it("tells an I-beam from an arrow, a cross and an empty cursor", () => {
    expect(isTextCursor(TEXT)).toBe(true);
    expect(isTextCursor(ARROW)).toBe(false);
    const cross = Array.from({ length: 11 }, (_, row) =>
      row === 5 ? "#".repeat(11) : `${".".repeat(5)}#${".".repeat(5)}`,
    );
    expect(isTextCursor(cursor(cross, 5, 5))).toBe(false);
    expect(isTextCursor({ rgbaPixels: [], w: 0, h: 0, hotx: 0, hoty: 0 })).toBe(false);
    expect(isTextCursor(undefined)).toBe(false);
  });

  it("reports text as soon as the computer shows its I-beam, and zooms in on it", () => {
    const fixture = touchFixture();
    tapAt(fixture, 60, 150);
    vi.advanceTimersByTime(90);
    expect(fixture.onTextField).not.toHaveBeenCalled();
    fixture.rfb._cursorImage = TEXT;
    vi.advanceTimersByTime(30);
    expect(fixture.onTextField.mock.calls).toEqual([[true]]);
    // A third of full size is too small to read, so it is doubled around the field.
    expect(fixture.style.transform).toBe("translate(-20px, -150px) scale(2)");

    // The next field has the same shape, which the computer does not send again.
    tapAt(fixture, 100, 160);
    vi.advanceTimersByTime(330);
    expect(fixture.onTextField.mock.calls).toEqual([[true], [true]]);

    tapAt(fixture, 100, 180);
    fixture.rfb._cursorImage = ARROW;
    vi.advanceTimersByTime(330);
    expect(fixture.onTextField).toHaveBeenLastCalledWith(false);
    expect(fixture.style.transform).toBe("");
  });

  it("reports nothing to type into when the pointer stays an arrow", () => {
    const fixture = touchFixture();
    tapAt(fixture, 60, 150);
    vi.advanceTimersByTime(900);
    expect(fixture.onTextField).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(fixture.onTextField.mock.calls).toEqual([[false]]);
  });
});
