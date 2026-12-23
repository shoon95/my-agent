import { useLingui } from "@lingui/react/macro";
import { localDateKey, localizedClock, routineScheduleTimes } from "@rakazo/core";
import { useState } from "react";
import { useDateLocale, useUiLocale } from "../../lib/i18n/i18n";
import { formatCalendarDay } from "../../lib/native/calendar-day";
import { SettingsDateRow, settingsDateRowAvailable } from "../settings/settings-date-row";
import { SettingsGroup, SettingsRow } from "../settings/settings-group";
import { MenuPicker } from "../ui/menu-picker";

type RunAt = { day: string; time: string };

/** The time a one-time routine that never ran needs before it can be turned on. */
export function RoutineNewTime({
  value,
  passed,
  onChange,
}: {
  value: RunAt;
  /** Whether the time it was set for is known to have gone by. */
  passed: boolean;
  onChange: (value: RunAt) => void;
}) {
  const { t } = useLingui();
  const locale = useUiLocale();
  const dateLocale = useDateLocale();
  // The time it was set for stays a choice after another is picked.
  const [times] = useState(() => routineScheduleTimes(value.time));
  const setDay = (day: string) => onChange({ ...value, day });
  return (
    <SettingsGroup
      label={passed ? t`Its time has passed. Choose a new one.` : t`Choose when it runs.`}
    >
      {settingsDateRowAvailable() ? (
        <SettingsDateRow
          title={t`Date`}
          day={value.day}
          minimumDay={localDateKey(new Date())}
          onChange={setDay}
        />
      ) : (
        <SettingsRow title={t`Date`} value={formatCalendarDay(value.day, dateLocale)} />
      )}
      <MenuPicker
        label={t`Time of day`}
        value={value.time}
        choices={times.map((time) => ({ key: time, label: localizedClock(time, locale) }))}
        onChange={(time) => onChange({ ...value, time })}
      />
    </SettingsGroup>
  );
}
