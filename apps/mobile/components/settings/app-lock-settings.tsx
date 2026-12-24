import { useLingui } from "@lingui/react/macro";
import { Alert } from "react-native";
import {
  appLockSupported,
  notificationContentShown,
  setAppLock,
  setNotificationContentShown,
  useAppLock,
} from "../../lib/lock/app-lock";
import { hiddenContentMayShow } from "../../lib/lock/hidden-content";
import type { AuthResult, LockChoice } from "../../lib/lock/lock-state";
import { useSave } from "../../lib/query/query";
import { ACCOUNT_SETTINGS } from "../../lib/query/settings-target";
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

  const changeContent = async (next: boolean) => {
    const result = await setNotificationContentShown(next);
    if (result === "ok" && !next)
      void hiddenContentMayShow().then((mayShow) => {
        if (mayShow)
          Alert.alert(
            t`Show content in notifications`,
            t`Couldn't check with the server, so notifications may still show names and messages. Open the app again when you're online.`,
          );
      });
    return result;
  };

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
      footer={t`Opens with your fingerprint, face or screen lock, and hides the app in recent apps. Applies to this phone only.`}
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
          detail={t`When off, names and messages stay hidden. Incoming calls still show who is calling.`}
          disabled={save.pending}
          value={shown}
          onChange={(next) => save.run(() => changeContent(next))}
        />
      )}
    </SettingsGroup>
  );
}
