import { AssistantNotices } from "../../../components/personal/AssistantNotices";
import { PhoneNotifications } from "../../../components/settings/phone-notifications";
import { QuietHoursSettings } from "../../../components/settings/quiet-hours-settings";
import { SettingsScreen } from "../../../components/settings/settings-screen";
import { useChatSettings } from "../../../lib/settings/chat-settings";

/** 비서가 먼저 말하는 것과 폰에 뜨는 알림을 한곳에서 정한다. */
export default function NotificationSettings() {
  const chat = useChatSettings();
  return (
    <SettingsScreen>
      <AssistantNotices />
      <QuietHoursSettings
        me={chat.me}
        disabled={chat.chatSaveDisabled}
        onChange={(quietHours) => chat.chatSave.run({ quietHours })}
      />
      <PhoneNotifications {...chat} />
    </SettingsScreen>
  );
}
