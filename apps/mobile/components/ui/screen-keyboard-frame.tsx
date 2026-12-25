import type { ReactNode } from "react";
import { useContext } from "react";
import { useKeyboardContext } from "react-native-keyboard-controller";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { CallKeyboardContext } from "../../lib/calls/call-keyboard-context";

/**
 * 자판이 뜬 만큼 화면 아래를 비워서, 아래쪽 글 칸과 단추가 자판 위에 남게 한다. 글 칸에 커서가 있는지는
 * 보지 않는다. 웹 화면 안의 글 칸은 앱이 알 수 없어서, 자판이 떠 있는데도 자리가 사라진다. 자판이 닫힌 것을
 * 놓쳐도 안드로이드에서는 라이브러리가 창의 여백을 보고 다시 맞추므로, 커서로 확인하지 않아도 된다.
 */
export function ScreenKeyboardFrame({ children }: { children: ReactNode }) {
  // 통화 중에는 바깥 틀이 통화 카드와 함께 이미 올린다.
  const rootAvoidsKeyboard = useContext(CallKeyboardContext);
  // 자판이 뜨면 0보다 작아진다.
  const { height } = useKeyboardContext().reanimated;
  const room = useAnimatedStyle(() => ({
    paddingBottom: rootAvoidsKeyboard ? 0 : Math.max(0, -height.value),
  }));
  return <Animated.View style={[{ flex: 1 }, room]}>{children}</Animated.View>;
}
