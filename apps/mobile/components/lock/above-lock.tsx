import type { ReactNode } from "react";
import { BackHandler, Modal } from "react-native";

/** 앱 화면과 따로 뜨는 창. 안의 맨 바깥 View에 `ABOVE_LOCK` 표시를 붙이면 앱을 가려도 보인다. */
export function AboveLock({ children }: { children: ReactNode }) {
  return (
    <Modal visible presentationStyle="fullScreen" onRequestClose={() => BackHandler.exitApp()}>
      {children}
    </Modal>
  );
}
