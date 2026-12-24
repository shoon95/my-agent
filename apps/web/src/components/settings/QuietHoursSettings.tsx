import { useLingui } from "@lingui/react/macro";
import type { Me, QuietHours } from "@rakazo/contracts";
import { DEFAULT_QUIET_HOURS } from "@rakazo/core";
import { quietHoursSetting } from "@rakazo/i18n/quiet-hours";
import { OptionSelect, toast } from "@rakazo/ui-web";
import { useId } from "react";
import { SettingsRow, SettingsSwitchRow } from "./SettingsRows";

type Props = {
  me: Pick<Me, "chatPreferences" | "timezone"> | undefined;
  disabled: boolean;
  onChange: (hours: QuietHours | null) => void;
};

/** The rows of the setting, inside a `SettingsGroup`. They show what is saved, never a guess. */
export function QuietHoursSettings({ me, disabled, onChange }: Props) {
  const { i18n } = useLingui();
  const id = useId();
  const setting = quietHoursSetting(me, i18n.locale);
  if (!setting) return null;
  return (
    <>
      <SettingsSwitchRow
        label={setting.title}
        description={setting.detail}
        checked={setting.on}
        disabled={disabled}
        onCheckedChange={(on) => onChange(on ? DEFAULT_QUIET_HOURS : null)}
      />
      {setting.times.map(({ edge, label, value, choices, pick }) => (
        <SettingsRow
          key={edge}
          label={label}
          labelFor={`${id}-${edge}`}
          control={
            <OptionSelect
              id={`${id}-${edge}`}
              aria-labelledby={`${id}-${edge}-label`}
              className="w-56 max-w-full"
              value={value}
              disabled={disabled}
              options={choices.map((choice) => ({ value: choice.key, label: choice.label }))}
              onValueChange={(key) => {
                const next = pick(key);
                if (next) onChange(next);
                else toast.error(setting.sameTime);
              }}
            />
          }
        />
      ))}
      {setting.on ? (
        <SettingsRow
          label={setting.timezone.label}
          control={
            <span className="text-body text-muted-foreground">{setting.timezone.value}</span>
          }
        />
      ) : null}
    </>
  );
}
