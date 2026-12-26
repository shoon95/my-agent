import type { ReactNode } from "react";
import { useKeyboardHandler } from "react-native-keyboard-controller";
import Animated, { useAnimatedStyle, useSharedValue } from "react-native-reanimated";

/**
 * 자판이 뜬 만큼 아래를 비워서, 안쪽 스크롤 칸이 자판 위에서 끝나게 한다. 안드로이드의 창은 자판이 떠도 줄지 않는다.
 *
 * 자판을 따라 조금씩 비우지 않고 뜨기 시작할 때 한 번에 비운다. 안드로이드의 스크롤 칸은 줄어들기 바로 전에
 * 보이던 글 칸만 자판 위로 올리고, 첫 번은 천천히 올린다. 조금씩 비우면 아래쪽 글 칸은 다 올라오기 전에 가려져서
 * 거기서 멈춘다.
 */
export function KeyboardRoom({
  taken = 0,
  opened = 0,
  enabled = true,
  children,
}: {
  /** 바깥 틀이 이미 비워 둔 아래 여백. */
  taken?: number;
  /** 이 틀이 생길 때 이미 떠 있던 자판의 높이. */
  opened?: number;
  /** 거짓이면 자판이 떠도 비우지 않는다. */
  enabled?: boolean;
  children: ReactNode;
}) {
  const keyboard = useSharedValue(opened);
  useKeyboardHandler(
    {
      onStart: ({ height }) => {
        "worklet";
        keyboard.value = height;
      },
      // 뜨다가 그만두면 시작할 때 들은 높이와 다르게 끝난다.
      onEnd: ({ height }) => {
        "worklet";
        keyboard.value = height;
      },
    },
    [],
  );
  const room = useAnimatedStyle(() => ({
    paddingBottom: enabled ? Math.max(0, keyboard.value - taken) : 0,
  }));
  return <Animated.View style={[{ flex: 1 }, room]}>{children}</Animated.View>;
}
