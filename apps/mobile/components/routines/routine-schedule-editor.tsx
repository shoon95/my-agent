import { useLingui } from "@lingui/react/macro";
import type { CronFreq, CronUnit } from "@rakazo/core";
import {
  CRON_FREQS,
  clampIntervalAmount,
  cronFromPreset,
  cronIntervalAmounts,
  localizedClock,
  routineScheduleTimes,
} from "@rakazo/core";
import { cronLabels } from "@rakazo/i18n/cron";
import { useUiLocale } from "../../lib/i18n/i18n";
import type { EditedPreset, ScheduleDay } from "../../lib/routines/schedule-day";
import { MONTH_DAYS, scheduleDay, withScheduleDay } from "../../lib/routines/schedule-day";
import { SettingsGroup, SettingsInputRow } from "../settings/settings-group";
import { MenuPicker } from "../ui/menu-picker";

const UNITS: CronUnit[] = ["minutes", "hours", "days"];
const TIMED: CronFreq[] = ["Every day", "Weekdays", "Every week", "Every month"];
const REMOVE = "remove";

/** One schedule of a routine, as native menus. Removing it is the last choice of its first menu. */
export function RoutineScheduleEditor({
  value,
  advanced = true,
  onChange,
  onRemove,
}: {
  value: EditedPreset;
  /** Offers writing the schedule as a rule. A schedule already written so always shows its rule. */
  advanced?: boolean;
  onChange: (next: EditedPreset) => void;
  onRemove: () => void;
}) {
  const { t } = useLingui();
  const locale = useUiLocale();
  const freqLabel: Record<CronFreq, string> = {
    "Every hour": t`Every hour`,
    "Every day": t`Every day`,
    Weekdays: t`Weekdays`,
    "Every week": t`Weekly`,
    "Every month": t`Monthly`,
    Interval: t`Interval`,
    Advanced: t`Advanced`,
  };
  const unitLabel: Record<CronUnit, string> = {
    minutes: t`minutes`,
    hours: t`hours`,
    days: t`days`,
  };
  // A weekday or a date is read back from the rule it is saved as.
  const picked = scheduleDay(value);
  const freqShown = picked?.freq ?? value.freq;
  const time = picked?.time ?? value.time;
  const times = routineScheduleTimes(time);
  const weekdays = cronLabels(locale).weekdayNames;
  const monthDay = new Intl.DateTimeFormat(locale, { day: "numeric" });
  const patchDay = (partial: Partial<ScheduleDay>) =>
    picked && onChange(withScheduleDay(value, { ...picked, ...partial }));
  const patch = (partial: Partial<EditedPreset>) => onChange({ ...value, ...partial });
  return (
    <SettingsGroup>
      <MenuPicker
        key="freq"
        label={t`How often`}
        value={freqShown}
        choices={[
          ...CRON_FREQS.filter(
            (freq) => freq !== "Advanced" || advanced || freqShown === "Advanced",
          ).map((freq) => ({ key: freq, label: freqLabel[freq] })),
          { key: REMOVE, label: t`Remove schedule`, destructive: true },
        ]}
        onChange={(key) => {
          if (key === REMOVE) {
            onRemove();
            return;
          }
          const freq = key as CronFreq;
          // Advanced starts from the schedule shown, so switching to it changes nothing yet.
          if (freq === freqShown) return;
          patch(
            freq === "Advanced"
              ? { freq, cron: cronFromPreset(value), written: true }
              : { freq, time, written: false },
          );
        }}
      />
      {value.freq === "Interval" ? (
        <MenuPicker
          key="amount"
          label={t`Every`}
          value={String(value.n)}
          choices={cronIntervalAmounts(value.unit, value.n).map((n) => ({
            key: String(n),
            label: String(n),
          }))}
          onChange={(key) => patch({ n: Number(key) })}
        />
      ) : null}
      {value.freq === "Interval" ? (
        <MenuPicker
          key="unit"
          label={t`Unit`}
          value={value.unit}
          choices={UNITS.map((unit) => ({ key: unit, label: unitLabel[unit] }))}
          onChange={(key) => {
            const unit = key as CronUnit;
            patch({ unit, n: clampIntervalAmount(value.n, unit) });
          }}
        />
      ) : null}
      {picked ? (
        <MenuPicker
          key="day"
          label={picked.freq === "Every week" ? t`Day` : t`Date`}
          value={String(picked.day)}
          choices={
            picked.freq === "Every week"
              ? // Monday first, as the week reads in the schedule's own words.
                [1, 2, 3, 4, 5, 6, 0].map((day) => ({
                  key: String(day),
                  label: weekdays[day] ?? "",
                }))
              : [...MONTH_DAYS, ...(picked.day > MONTH_DAYS.length ? [picked.day] : [])].map(
                  (day) => ({
                    key: String(day),
                    // January has every date.
                    label: monthDay.format(new Date(2026, 0, day)),
                  }),
                )
          }
          onChange={(key) => patchDay({ day: Number(key) })}
        />
      ) : null}
      {TIMED.includes(freqShown) ? (
        <MenuPicker
          key="time"
          label={t`Time of day`}
          value={time}
          choices={times.map((time) => ({ key: time, label: localizedClock(time, locale) }))}
          onChange={(next) => (picked ? patchDay({ time: next }) : patch({ time: next }))}
        />
      ) : null}
      {freqShown === "Advanced" ? (
        <SettingsInputRow
          key="cron"
          accessibilityLabel={t`Cron expression`}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="*/3 * * * *"
          value={value.cron}
          // 고치는 도중에 하루짜리 규칙이 되어도 입력칸이 사라지지 않게 한다.
          onChangeText={(cron) => patch({ cron, written: true })}
        />
      ) : null}
    </SettingsGroup>
  );
}
