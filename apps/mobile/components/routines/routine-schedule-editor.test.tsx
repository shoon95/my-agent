import type { CronPreset } from "@rakazo/core";
import { cronFromPreset, presetFromCron } from "@rakazo/core";
import { expect, it, vi } from "vitest";
import { RoutineScheduleEditor } from "./routine-schedule-editor";

vi.mock("react-native", () => ({
  StyleSheet: { create: (styles: object) => styles },
  View: () => null,
}));
vi.mock("../../lib/i18n/i18n", () => ({ useUiLocale: () => "en" }));
vi.mock("../ui/menu-picker", () => ({ MenuPicker: () => null }));
vi.mock("../settings/settings-group", () => ({
  SettingsGroup: () => null,
  SettingsInputRow: () => null,
  SettingsRow: () => null,
}));
vi.mock("../native/native-action-button", () => ({ NativeActionButton: () => null }));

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
  const [freq, , , days, date, time, words, rule] = RoutineScheduleEditor({
    ...{ value, advanced, onChange, onRemove: vi.fn() },
  }).props.children as (Picker | null)[];
  const last = () => onChange.mock.lastCall![0];
  const buttons = (days as unknown as { props: { children: DayButton[] } } | null)?.props.children;
  return { freq: freq!, buttons, date, time, words, rule, last };
}
type DayButton = {
  props: { accessibilityLabel: string; selected: boolean; onPress: () => void };
};

it("요일을 여러 개 눌러 고르고 날짜와 시각을 바꾼다", () => {
  const both = edit("0 9 * * 1,3");
  expect([both.freq.props.value, both.rule, both.words]).toEqual(["Every week", null, null]);
  const on = both.buttons!.filter((button) => button.props.selected);
  expect(on.map((button) => button.props.accessibilityLabel)).toEqual(["Monday", "Wednesday"]);
  const press = (day: string) =>
    both.buttons!.find((button) => button.props.accessibilityLabel === day)!.props.onPress();
  press("Friday");
  expect(cronFromPreset(both.last())).toBe("0 9 * * 1,3,5");
  press("Monday");
  expect(cronFromPreset(both.last())).toBe("0 9 * * 3");
  both.time!.props.onChange("6:00 PM");
  expect(cronFromPreset(both.last())).toBe("0 18 * * 1,3");
  both.freq.props.onChange("Every day");
  expect(cronFromPreset(both.last())).toBe("0 9 * * *");

  const month = edit("0 9 1 * *");
  month.date!.props.onChange("25");
  expect(cronFromPreset(month.last())).toBe("0 9 25 * *");
});

it("고급 설정을 열기 전에는 반복 규칙 대신 읽을 수 있는 말을 보여 준다", () => {
  const twice = edit("0 9,18 * * *");
  expect(twice.rule).toBeNull();
  expect(twice.words!.props).toMatchObject({ title: "Every day at 9:00 AM and 6:00 PM" });
  expect(twice.freq.props.choices.at(-2)).toEqual({ key: "Advanced", label: "Custom" });
  expect(edit("*/10 9-18 * * 1-5").words!.props).toMatchObject({
    title: "특별한 규칙으로 반복해요",
  });
  const open = edit("0 9,18 * * *", true);
  expect([open.words, open.rule!.props.value]).toEqual([null, "0 9,18 * * *"]);
});

it("반복 규칙은 고급에서만 고르고 쓴다", () => {
  const keys = (picker: Picker) => picker.props.choices.map(({ key }) => key);
  expect(keys(edit("0 9 * * *").freq)).not.toContain("Advanced");
  // 고치다가 잠깐 요일을 고른 규칙이 되어도 입력칸이 남아 있다.
  const both = edit("0 9 * 3 1,3", true);
  (both.rule as unknown as { props: { onChangeText: (cron: string) => void } }).props.onChangeText(
    "0 9 * * 1",
  );
  const typing = RoutineScheduleEditor({
    ...{ value: both.last(), advanced: true, onChange: vi.fn(), onRemove: vi.fn() },
  }).props.children as (Picker | null)[];
  expect([typing[3], typing[7]?.props.value]).toEqual([null, "0 9 * * 1"]);
  const weekly = edit("0 9 * * 2", true);
  weekly.freq.props.onChange("Advanced");
  const written = weekly.last();
  expect(cronFromPreset(written)).toBe("0 9 * * 2");
  const shown = RoutineScheduleEditor({ value: written, onChange: vi.fn(), onRemove: vi.fn() });
  expect(shown.props.children[0].props.value).toBe("Advanced");
});
