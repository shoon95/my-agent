import type { ReactNode } from "react";
import { useContext } from "react";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { CallKeyboardContext } from "../../lib/calls/call-keyboard-context";
import { useThreadKeyboard } from "../../lib/thread/scroll/thread-keyboard";

/** 자판이 뜬 만큼 화면 아래를 비워서, 아래쪽 글 칸과 단추가 자판 위에 남게 한다. */
export function ScreenKeyboardFrame({ children }: { children: ReactNode }) {
  // 통화 중에는 바깥 틀이 통화 카드와 함께 이미 올린다.
  const rootAvoidsKeyboard = useContext(CallKeyboardContext);
  const keyboard = useThreadKeyboard({ restoreOnFocus: true });
  const room = useAnimatedStyle(() => ({
    paddingBottom: rootAvoidsKeyboard ? 0 : keyboard.height.value,
  }));
  return <Animated.View style={[{ flex: 1 }, room]}>{children}</Animated.View>;
}
