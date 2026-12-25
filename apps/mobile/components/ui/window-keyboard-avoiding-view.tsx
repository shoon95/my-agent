import type { ComponentRef, ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { findNodeHandle } from "react-native";
import {
  KeyboardAvoidingView,
  KeyboardControllerNative,
  KeyboardEvents,
} from "react-native-keyboard-controller";

// 제목줄이나 시트 때문에 창의 맨 위에서 시작하지 않는 화면을, 창에서의 자리만큼 더해 자판 위로 올린다.
// 화면이 막 뜰 때는 자리를 재지 못할 수 있어서 자판이 뜨기 직전마다 다시 잰다. `automaticOffset`은 다시 재지 않고,
// React Native의 `measureInWindow`는 새 구조의 아이폰에서 시트의 자리를 빼고 잰다.
export function WindowKeyboardAvoidingView({
  style,
  children,
}: {
  style: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  // The library still types its ref as the View component, not the host instance it holds.
  const ref = useRef<ComponentRef<typeof KeyboardAvoidingView>>(null);
  const top = useRef(0);
  const [offset, setOffset] = useState(0);
  const measure = useCallback(() => {
    const tag = findNodeHandle(ref.current);
    if (tag == null) return;
    KeyboardControllerNative.viewPositionInWindow(tag).then(
      // 라이브러리가 부모 안에서의 자리를 스스로 더하므로 그만큼 뺀다.
      ({ y }) => setOffset(y - top.current),
      () => {},
    );
  }, []);
  useEffect(() => {
    const subscription = KeyboardEvents.addListener("keyboardWillShow", measure);
    return () => subscription.remove();
  }, [measure]);
  return (
    <KeyboardAvoidingView
      ref={ref}
      behavior="padding"
      keyboardVerticalOffset={offset}
      onLayout={({ nativeEvent }) => {
        top.current = nativeEvent.layout.y;
        measure();
      }}
      style={style}
    >
      {children}
    </KeyboardAvoidingView>
  );
}
