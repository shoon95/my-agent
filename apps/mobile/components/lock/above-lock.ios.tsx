import { requireNativeView } from "expo";
import type { ReactNode } from "react";
import type { ViewProps } from "react-native";
import { Modal, StyleSheet, View } from "react-native";
import { appLockSupported, useAppLock } from "../../lib/lock/app-lock";
import { isClosed } from "../../lib/lock/lock-state";

// 예전 설치 파일에는 없다. 그 앱은 잠기지 않아 이 화면도 뜨지 않는다.
const ScreenCover = appLockSupported ? requireNativeView<ViewProps>("RakazoScreenCover") : null;

/**
 * 앱을 가리는 창 안에 그린다. 모달은 열려 있는 시트에 막히고, 떠도 그 창 아래에 깔린다.
 * `calls`는 그 위에 띄울 걸려 온 통화다.
 */
export function AboveLock({ children, calls }: { children: ReactNode; calls?: ReactNode }) {
  if (!ScreenCover) return children;
  return (
    <ScreenCover style={StyleSheet.absoluteFill}>
      {children}
      {calls}
    </ScreenCover>
  );
}

/** 걸려 온 통화를 그리는 창. 잠긴 동안에는 `AboveLock` 안에서 잠금 화면을 덮는다. */
export function CallWindow({ children }: { children: ReactNode }) {
  if (isClosed(useAppLock())) return <View style={StyleSheet.absoluteFill}>{children}</View>;
  return (
    <Modal visible presentationStyle="fullScreen">
      {children}
    </Modal>
  );
}
