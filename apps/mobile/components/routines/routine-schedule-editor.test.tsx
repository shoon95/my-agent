import type { CronPreset } from "@rakazo/core";
import { cronFromPreset, presetFromCron } from "@rakazo/core";
import { expect, it, vi } from "vitest";
import { RoutineScheduleEditor } from "./routine-schedule-editor";

vi.mock("../../lib/i18n/i18n", () => ({ useUiLocale: () => "en" }));
vi.mock("../ui/menu-picker", () => ({ MenuPicker: () => null }));
vi.mock("../settings/settings-group", () => ({
  SettingsGroup: () => null,
  SettingsInputRow: () => null,
}));

it.each([
  ["Every week", "Weekly", "0 9 * * 1"],
  ["Every month", "Monthly", "0 9 1 * *"],
] as const)("names the fixed date of %s without changing its preset", (freq, label, cron) => {
  const value: CronPreset = { freq, time: "9:00 AM", n: 1, unit: "days", cron: "" };
  const onChange = vi.fn();
  const editor = RoutineScheduleEditor({ value, onChange, onRemove: vi.fn() });
  const picker = editor.props.children[0];
  expect(picker.props.choices.find((choice: { key: string }) => choice.key === freq)).toEqual({
    key: freq,
    label,
  });
  picker.props.onChange(freq);
  expect(onChange).not.toHaveBeenCalled();
  expect(cronFromPreset(value)).toBe(cron);
});

type Picker = {
  props: {
    value: string;
    choices: { key: string; label: string }[];
    onChange: (key: string) => void;
  };
};
function edit(cron: string, advanced = false) {
  const onChange = vi.fn();
  const value = presetFromCron(cron);
  const [freq, , , day, time, rule] = RoutineScheduleEditor({
    ...{ value, advanced, onChange, onRemove: vi.fn() },
  }).props.children as Picker[];
  const last = () => onChange.mock.lastCall![0];
  return { freq: freq!, day, time, rule, last };
}

it("규칙을 몰라도 요일과 날짜를 고른다", () => {
  const tuesday = edit("0 9 * * 2");
  expect([tuesday.freq.props.value, tuesday.day!.props.value]).toEqual(["Every week", "2"]);
  expect(tuesday.rule).toBeNull();
  tuesday.day!.props.onChange("5");
  expect(cronFromPreset(tuesday.last())).toBe("0 9 * * 5");
  tuesday.time!.props.onChange("6:00 PM");
  expect(cronFromPreset(tuesday.last())).toBe("0 18 * * 2");
  tuesday.freq.props.onChange("Every day");
  expect(cronFromPreset(tuesday.last())).toBe("0 9 * * *");

  const month = edit("0 9 1 * *");
  month.day!.props.onChange("25");
  expect(cronFromPreset(month.last())).toBe("0 9 25 * *");
});

it("반복 규칙은 고급에서만 고르고, 이미 규칙으로 된 일정은 그대로 보여 준다", () => {
  const keys = (picker: Picker) => picker.props.choices.map(({ key }) => key);
  expect(keys(edit("0 9 * * *").freq)).not.toContain("Advanced");
  expect(edit("0 9 * * 1,3").rule).not.toBeNull();
  // 고치다가 잠깐 하루짜리 규칙이 되어도 입력칸이 남아 있다.
  const both = edit("0 9 * * 1,3");
  (both.rule as unknown as { props: { onChangeText: (cron: string) => void } }).props.onChangeText(
    "0 9 * * 1",
  );
  const typing = RoutineScheduleEditor({
    ...{ value: both.last(), advanced: false, onChange: vi.fn(), onRemove: vi.fn() },
  }).props.children as (Picker | null)[];
  expect([typing[3], typing[5]?.props.value]).toEqual([null, "0 9 * * 1"]);
  const weekly = edit("0 9 * * 2", true);
  weekly.freq.props.onChange("Advanced");
  const written = weekly.last();
  expect(cronFromPreset(written)).toBe("0 9 * * 2");
  const shown = RoutineScheduleEditor({ value: written, onChange: vi.fn(), onRemove: vi.fn() });
  expect(shown.props.children[0].props.value).toBe("Advanced");
});
