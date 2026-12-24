import type { Me, QuietHours } from "@rakazo/contracts";
import { DEFAULT_QUIET_HOURS } from "@rakazo/core";
import { quietHoursSetting } from "@rakazo/i18n/quiet-hours";
import { useMemo } from "react";
import { Alert } from "react-native";
import { useUiLocale } from "../../lib/i18n/i18n";
import { MenuPicker } from "../ui/menu-picker";
import { SettingsGroup, SettingsRow, SettingsSwitch } from "./settings-group";

type Props = {
  me: Pick<Me, "chatPreferences" | "timezone"> | undefined;
  disabled: boolean;
  onChange: (hours: QuietHours | null) => void;
};

/** Shows what is saved, never a guess: nothing until the account loads. */
export function QuietHoursSettings({ me, disabled, onChange }: Props) {
  const locale = useUiLocale();
  const setting = useMemo(() => quietHoursSetting(me, locale), [me, locale]);
  if (!setting) return null;
  return (
    <SettingsGroup footer={setting.detail}>
      <SettingsSwitch
        label={setting.title}
        value={setting.on}
        disabled={disabled}
        onChange={(on) => onChange(on ? DEFAULT_QUIET_HOURS : null)}
      />
      {setting.times.map(({ edge, label, value, choices, pick }) => (
        <MenuPicker
          key={edge}
          label={label}
          choices={choices}
          value={value}
          disabled={disabled}
          onChange={(key) => {
            const next = pick(key);
            if (next) onChange(next);
            else Alert.alert(setting.title, setting.sameTime);
          }}
        />
      ))}
      {setting.on ? (
        <SettingsRow title={setting.timezone.label} value={setting.timezone.value} />
      ) : null}
    </SettingsGroup>
  );
}
