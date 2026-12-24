import type { AlertButton } from "react-native";

/**
 * 일정을 눌렀을 때 알림 창에 놓을 단추. 안드로이드의 알림 창은 단추를 셋까지만 보이고 나머지는 버리므로,
 * `room`보다 많으면 첫 단추만 두고 나머지는 '더 보기'로 넘긴다.
 */
export function entryAlertButtons(
  actions: AlertButton[],
  words: { more: string; close: string },
  showRest: (rest: AlertButton[]) => void,
  room: number,
): AlertButton[] {
  const close: AlertButton = { text: words.close, style: "cancel" };
  if (actions.length < room) return [...actions, close];
  return [actions[0]!, { text: words.more, onPress: () => showRest(actions.slice(1)) }, close];
}
