import { t } from "@lingui/core/macro";
import type * as ReactNative from "react-native";

/**
 * 단추를 정하지 않은 알림 창의 "OK"를 앱 언어로 보인다. React Native는 안드로이드에서 이 글자를
 * 그대로 쓰고, 아이폰에서는 앱에서 고른 언어가 아니라 기기의 언어로 쓴다.
 */
export function localizeAlertButton(
  { Alert }: Pick<typeof ReactNative, "Alert"> = require("react-native"),
): void {
  const show = Alert.alert;
  Alert.alert = (title, message, buttons, options) =>
    show(title, message, buttons ?? [{ text: t`OK`, style: "cancel" }], options);
}
