import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CallKeyboardContext } from "../../lib/calls/call-keyboard-context";
import { useThreadKeyboard } from "../../lib/thread/scroll/thread-keyboard";
import { ScreenKeyboardFrame } from "./screen-keyboard-frame";

const keyboard = vi.hoisted(() => ({ height: { value: 0 } }));

vi.mock("react-native-reanimated", () => ({
  default: {
    View: ({ style, children }: { style: object[]; children: React.ReactNode }) => (
      <div style={Object.assign({}, ...style)}>{children}</div>
    ),
  },
  useAnimatedStyle: (style: () => object) => style(),
}));
vi.mock("../../lib/thread/scroll/thread-keyboard", () => ({
  useThreadKeyboard: vi.fn(() => keyboard),
}));

function room(height: number, call = false) {
  keyboard.height.value = height;
  const html = renderToStaticMarkup(
    <CallKeyboardContext.Provider value={call}>
      <ScreenKeyboardFrame>화면</ScreenKeyboardFrame>
    </CallKeyboardContext.Provider>,
  );
  expect(html).toContain("화면");
  return /padding-bottom:([^;"]*)/.exec(html)?.[1];
}

describe("화면 아래를 자판만큼 비우는 틀", () => {
  it("자판 높이만큼 비우고, 자판이 내려가면 다시 채운다", () => {
    expect(room(336)).toBe("336px");
    expect(room(0)).toBe("0");
  });

  it("통화 중에는 바깥 틀이 올려 주므로 두 번 올리지 않는다", () => {
    expect(room(336, true)).toBe("0");
  });

  it("자판이 뜬 채로 다른 칸을 눌러도 비운 자리를 지킨다", () => {
    room(336);
    expect(useThreadKeyboard).toHaveBeenLastCalledWith({ restoreOnFocus: true });
  });
});
