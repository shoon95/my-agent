import { registerPushToken } from "../notifications/push";
import { notificationContentShown } from "./app-lock";

/**
 * 알림 내용을 가린 뒤에도 보일 수 있는지. 옛 앱이 등록한 푸시는 시스템이 바로 그려 앱이 가리지 못한다.
 * 다시 등록해 바뀌었는지 서버에 확인하고, 답을 기다리는 사이 내용을 다시 보이게 했으면 거짓이다.
 */
export async function hiddenContentMayShow() {
  return !(await registerPushToken()) && notificationContentShown() === false;
}
