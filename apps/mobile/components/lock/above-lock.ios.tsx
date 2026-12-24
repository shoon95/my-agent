import { requireNativeView } from "expo";
import type { ReactNode } from "react";
import type { ViewProps } from "react-native";
import { StyleSheet } from "react-native";
import { appLockSupported } from "../../lib/lock/app-lock";

// 예전 설치 파일에는 없다. 그 앱은 잠기지 않아 이 화면도 뜨지 않는다.
const ScreenCover = appLockSupported ? requireNativeView<ViewProps>("RakazoScreenCover") : null;

/** 앱을 가리는 창 안에 그린다. 모달은 열려 있는 시트에 막히고, 떠도 그 창 아래에 깔린다. */
export function AboveLock({ children }: { children: ReactNode }) {
  return ScreenCover ? (
    <ScreenCover style={StyleSheet.absoluteFill}>{children}</ScreenCover>
  ) : (
    children
  );
}
