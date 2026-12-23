import { useLingui } from "@lingui/react/macro";
import { Alert } from "react-native";
import { appLockSupported, setAppLock, useAppLock } from "../../lib/lock/app-lock";
import type { LockChoice } from "../../lib/lock/lock-state";
import { useSave } from "../../lib/query/query";
import { ACCOUNT_SETTINGS } from "../../lib/query/settings-target";
import { MenuPicker } from "../ui/menu-picker";
import { SettingsGroup } from "./settings-group";

export function AppLockSettings() {
  const { t } = useLingui();
  const lock = useAppLock();
  const save = useSave({
    target: ACCOUNT_SETTINGS,
    save: setAppLock,
    onSaved: (result) => {
      if (result === "noScreenLock")
        Alert.alert(t`App lock`, t`Turn on a screen lock in this phone's settings first.`);
      if (result === "failed") Alert.alert(t`App lock`, t`Couldn't unlock. Try again.`);
    },
    onFailed: () => Alert.alert(t`App lock`, t`Could not save`),
  });
  if (!appLockSupported) return null;

  const value: LockChoice = lock.state === "off" ? "off" : lock.delay;
  const choices: { key: LockChoice; label: string }[] = [
    { key: "off", label: t`Off` },
    { key: "now", label: t`Right away` },
    { key: "1m", label: t`After 1 minute` },
    { key: "15m", label: t`After 15 minutes` },
  ];

  return (
    <SettingsGroup
      footer={t`Opens with your fingerprint, face or screen lock, and hides the app in recent apps. Applies to this phone only. Notifications still show message text.`}
    >
      <MenuPicker
        label={t`App lock`}
        disabled={save.pending}
        choices={choices}
        value={value}
        onChange={(key) => save.run(key as LockChoice)}
      />
    </SettingsGroup>
  );
}
