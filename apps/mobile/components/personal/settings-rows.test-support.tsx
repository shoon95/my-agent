import type { ReactNode } from "react";
import { createElement } from "react";

type Row = {
  title: string;
  detail?: string;
  value?: string;
  accessibilityLabel?: string;
  disabled?: boolean;
  trailing?: ReactNode;
  onPress?: () => void;
};
type Switch = {
  label: string;
  value: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
};
type Input = { accessibilityLabel?: string; value?: string; onChangeText?: (text: string) => void };

/** 설정 줄 부품의 DOM 대역. 누르는 줄은 단추로, 나머지는 글로 그린다. */
export const settingsRows = {
  SettingsGroup: (props: { label?: string; footer?: string; children: ReactNode }) =>
    createElement("section", {}, props.label, props.children, props.footer),
  SettingsFooter: (props: { children: string }) => createElement("p", {}, props.children),
  SettingsRow: (row: Row) =>
    createElement(
      "div",
      {},
      row.onPress
        ? createElement(
            "button",
            {
              type: "button",
              "aria-label": row.accessibilityLabel ?? row.title,
              disabled: row.disabled,
              onClick: row.onPress,
            },
            row.title,
          )
        : row.title,
      row.detail,
      row.value,
      row.trailing,
    ),
  SettingsSwitch: (row: Switch) =>
    createElement(
      "button",
      {
        type: "button",
        role: "switch",
        "aria-label": row.label,
        disabled: row.disabled,
        onClick: () => row.onChange(!row.value),
      },
      row.label,
    ),
  SettingsInputRow: (row: Input) =>
    createElement("input", {
      "aria-label": row.accessibilityLabel,
      value: row.value,
      onChange: (event: { target: { value: string } }) => row.onChangeText?.(event.target.value),
    }),
};
