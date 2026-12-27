import { BOT_SECTION_NAME_MAX_LENGTH } from "@rakazo/contracts";
import { truncatePlainText } from "@rakazo/core";
import { Alert } from "react-native";

/** 저장할 섹션 이름. 비었거나 그대로면 null. */
export function submittedSectionName(value: string, current?: string): string | null {
  const name = truncatePlainText(value.trim(), BOT_SECTION_NAME_MAX_LENGTH).trimEnd();
  return name && name !== current ? name : null;
}

/**
 * Asks for a section name with the iOS system prompt (Alert.prompt is iOS-only). Empty and
 * unchanged names are ignored.
 */
export function promptSectionName(input: {
  title: string;
  cancelLabel: string;
  submitLabel: string;
  defaultValue?: string;
  onSubmit: (name: string) => void;
}) {
  Alert.prompt(
    input.title,
    undefined,
    [
      { text: input.cancelLabel, style: "cancel" },
      {
        text: input.submitLabel,
        onPress: (value?: string) => {
          const name = submittedSectionName(value ?? "", input.defaultValue);
          if (name) input.onSubmit(name);
        },
      },
    ],
    "plain-text",
    input.defaultValue,
  );
}
