import { select, t } from "@lingui/core/macro";
import { SpeakingStyleSchema } from "@rakazo/contracts";

/**
 * Each style with its name and the same answer in it. One message holds the answers, so a
 * translator writes them side by side: in the forms the language has (해요체 and 반말, vous and
 * tu), or else in formal and casual words.
 */
export function speakingStyleChoices() {
  const labels = { default: t`Default`, polite: t`Polite`, casual: t`Casual`, brief: t`Brief` };
  return SpeakingStyleSchema.options.map((style) => ({
    style,
    label: labels[style],
    example: select(style, {
      polite:
        "You have a dentist appointment tomorrow at 3 PM. Would you like me to remind you an hour before?",
      casual: "You've got the dentist tomorrow at 3 PM. Want a nudge an hour before?",
      brief: "Dentist tomorrow, 3 PM. Remind you an hour before?",
      other:
        "Suits its instructions and the chat. For example: You have a dentist appointment tomorrow at 3 PM. Should I remind you an hour before?",
    }),
  }));
}
