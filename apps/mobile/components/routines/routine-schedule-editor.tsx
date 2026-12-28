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
import { StyleSheet, View } from "react-native";
import { useUiLocale } from "../../lib/i18n/i18n";
import type { EditedPreset, ScheduleDay } from "../../lib/routines/schedule-day";
import {
  MONTH_DAYS,
  scheduleDay,
  scheduleWords,
  toggledDays,
  WEEK_DAYS,
  withScheduleDay,
} from "../../lib/routines/schedule-day";
import { NativeActionButton } from "../native/native-action-button";
import { SettingsGroup, SettingsInputRow, SettingsRow } from "../settings/settings-group";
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
  /** Offers writing the schedule as a rule. Without it, such a schedule reads as a sentence. */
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
    // Outside advanced nobody wrote a rule, so the schedule is only one the menus have no name for.
    Advanced: advanced ? t`Advanced` : t`Custom`,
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
  const labels = cronLabels(locale);
  const shortWeekday = new Intl.DateTimeFormat(locale, { weekday: "narrow" });
  const monthDay = new Intl.DateTimeFormat(locale, { day: "numeric" });
  const pick = (next: ScheduleDay) => onChange(withScheduleDay(value, next));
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
      {picked?.freq === "Every week" ? (
        <View key="days" accessibilityLabel={t`Day`} style={styles.days}>
          {WEEK_DAYS.map((day) => (
            <NativeActionButton
              key={day}
              // January 4, 2026 is a Sunday.
              label={shortWeekday.format(new Date(2026, 0, 4 + day))}
              accessibilityLabel={labels.weekdayNames[day]}
              fill
              style={styles.day}
              selected={picked.days.includes(day)}
              onPress={() => pick({ ...picked, days: toggledDays(picked.days, day) })}
            />
          ))}
        </View>
      ) : null}
      {picked?.freq === "Every month" ? (
        <MenuPicker
          key="date"
          label={t`Date`}
          value={String(picked.day)}
          choices={[...MONTH_DAYS, ...(picked.day > MONTH_DAYS.length ? [picked.day] : [])].map(
            (day) => ({
              key: String(day),
              // January has every date.
              label: monthDay.format(new Date(2026, 0, day)),
            }),
          )}
          onChange={(key) => pick({ ...picked, day: Number(key) })}
        />
      ) : null}
      {TIMED.includes(freqShown) ? (
        <MenuPicker
          key="time"
          label={t`Time of day`}
          value={time}
          choices={times.map((time) => ({ key: time, label: localizedClock(time, locale) }))}
          onChange={(next) => (picked ? pick({ ...picked, time: next }) : patch({ time: next }))}
        />
      ) : null}
      {freqShown === "Advanced" && !advanced ? (
        <SettingsRow
          key="words"
          title={scheduleWords(value.cron, labels) ?? t`특별한 규칙으로 반복해요`}
          detail={t`여기 없는 방식으로 바꾸려면 비서에게 말해 주세요.`}
        />
      ) : null}
      {freqShown === "Advanced" && advanced ? (
        <SettingsInputRow
          key="cron"
          accessibilityLabel={t`Cron expression`}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="*/3 * * * *"
          value={value.cron}
          // 고치는 도중에 요일을 고른 일정으로 읽혀도 입력칸이 사라지지 않게 한다.
          onChangeText={(cron) => patch({ cron, written: true })}
        />
      ) : null}
    </SettingsGroup>
  );
}

const styles = StyleSheet.create({
  days: { flexDirection: "row", gap: 4, paddingHorizontal: 12, paddingVertical: 8 },
  day: { flex: 1, paddingHorizontal: 0 },
});
