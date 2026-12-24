import { useLingui } from "@lingui/react/macro";
import { Alert } from "react-native";
import {
  appLockSupported,
  notificationContentShown,
  setAppLock,
  setNotificationContentShown,
  useAppLock,
} from "../../lib/lock/app-lock";
import type { AuthResult, LockChoice } from "../../lib/lock/lock-state";
import { notificationContent } from "../../lib/native/notification-content";
import { useSave } from "../../lib/query/query";
import { ACCOUNT_SETTINGS } from "../../lib/query/settings-target";
import { personalServer } from "../../lib/settings/personal-server";
import { MenuPicker } from "../ui/menu-picker";
import { SettingsGroup, SettingsSwitch } from "./settings-group";

export function AppLockSettings() {
  const { t } = useLingui();
  const lock = useAppLock();
  const save = useSave({
    target: ACCOUNT_SETTINGS,
    // 둘 다 인증을 물을 수 있어 한 번에 하나만 바꾼다.
    save: (change: () => Promise<AuthResult>) => change(),
    onSaved: (result) => {
      if (result === "noScreenLock")
        Alert.alert(t`App lock`, t`Turn on a screen lock in this phone's settings first.`);
      if (result === "failed") Alert.alert(t`App lock`, t`Couldn't unlock. Try again.`);
    },
    onFailed: () => Alert.alert(t`App lock`, t`Could not save`),
  });
  if (!appLockSupported) return null;

  const shown = notificationContentShown();
  const value: LockChoice = lock.state === "off" ? "off" : lock.delay;
  const choices: { key: LockChoice; label: string }[] = [
    { key: "off", label: t`Off` },
    { key: "now", label: t`Right away` },
    { key: "1m", label: t`After 1 minute` },
    { key: "15m", label: t`After 15 minutes` },
  ];

  return (
    <SettingsGroup
      footer={
        notificationContent
          ? t`Opens with your fingerprint, face or screen lock, and hides the app in recent apps. Applies to this phone only.`
          : t`Opens with your fingerprint, face or screen lock, and hides the app in recent apps. Applies to this phone only. Notifications still show message text.`
      }
    >
      <MenuPicker
        label={t`App lock`}
        disabled={save.pending}
        choices={choices}
        value={value}
        onChange={(key) => save.run(() => setAppLock(key as LockChoice))}
      />
      {shown === null ? null : (
        <SettingsSwitch
          label={t`Show content in notifications`}
          detail={[
            t`When off, names and messages stay hidden. Incoming calls still show who is calling.`,
            // 이런 푸시는 시스템이 바로 그려 앱이 가리지 못한다. 개인용 앱에는 푸시가 오지 않는다.
            !personalServer() &&
              t`Some notifications, such as ones set up by an older version of this app, can still show them.`,
          ]
            .filter(Boolean)
            .join("\n")}
          disabled={save.pending}
          value={shown}
          onChange={(next) => save.run(() => setNotificationContentShown(next))}
        />
      )}
    </SettingsGroup>
  );
}
