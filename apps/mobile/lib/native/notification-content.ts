import { requireOptionalNativeModule } from "expo-modules-core";

type NotificationContent = {
  /** 이 폰의 알림에 이름과 메시지를 보이는지. 저장된 값을 읽지 못하면 거짓이다. */
  showsContent(): boolean;
  /** 거짓이면 이미 떠 있는 내용도 거둔다. */
  setShowsContent(shown: boolean): Promise<void>;
};

const native = requireOptionalNativeModule<Partial<NotificationContent>>("RakazoNotifications");

/** 안드로이드에만 있고, 예전 설치 파일에는 없다. */
export const notificationContent = native?.setShowsContent ? (native as NotificationContent) : null;
