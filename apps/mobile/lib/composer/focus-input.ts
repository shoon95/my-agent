import type { TextInputInstance } from "react-native";
import { Keyboard } from "react-native";

/**
 * Focuses a text field and brings up the keyboard. Android's back key hides the keyboard but leaves
 * the field focused, and focusing it again would then do nothing.
 */
export function focusInput(input: TextInputInstance | null) {
  if (input?.isFocused() && !Keyboard.isVisible()) input.blur();
  input?.focus();
}
