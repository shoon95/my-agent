import type { ReactNode } from "react";
import { BackHandler, Modal } from "react-native";

/**
 * 앱 화면과 따로 뜨는 창. 안의 맨 바깥 View에 `ABOVE_LOCK` 표시를 붙이면 앱을 가려도 보인다.
 * `calls`는 그 위에 띄울 걸려 온 통화다.
 */
export function AboveLock({ children, calls }: { children: ReactNode; calls?: ReactNode }) {
  return (
    <>
      <Modal visible presentationStyle="fullScreen" onRequestClose={() => BackHandler.exitApp()}>
        {children}
      </Modal>
      {/* 나중에 뜬 창이 위로 간다. */}
      {calls}
    </>
  );
}

/** 걸려 온 통화를 그리는 창. 뒤로 가기로는 거절하지 않는다. */
export function CallWindow({ children }: { children: ReactNode }) {
  return (
    <Modal visible presentationStyle="fullScreen" onRequestClose={() => {}}>
      {children}
    </Modal>
  );
}
