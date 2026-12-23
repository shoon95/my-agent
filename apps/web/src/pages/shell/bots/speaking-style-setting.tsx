import { Trans, useLingui } from "@lingui/react/macro";
import type { Bot } from "@rakazo/contracts";
import { speakingStyleChoices } from "@rakazo/i18n/speaking-style";
import { FieldLabel, RadioGroup, RadioGroupItem } from "@rakazo/ui-web";
import { useId, useRef, useState } from "react";
import { useSave } from "../../../lib/query/query";
import { PanelSection, SettingsCard } from "./bot-settings-sections";

/** How the bot words its answers, picked by reading the same answer in each style. */
export function SpeakingStyleSetting({
  bot,
  canEdit,
  onSave,
}: {
  bot: Bot;
  canEdit: boolean;
  onSave: (patch: Pick<Bot, "speakingStyle">) => Promise<void>;
}) {
  const { t } = useLingui();
  const ids = useId();
  const [picked, setPicked] = useState(bot.speakingStyle);
  const latest = useRef(picked);
  const save = useSave({
    // Arrow keys pick as they move, so the choices stay enabled while one saves and only the
    // latest pick is written after it.
    save: async () => {
      let saved: Bot["speakingStyle"];
      while (saved !== latest.current) {
        saved = latest.current;
        try {
          await onSave({ speakingStyle: saved });
        } catch (error) {
          // A newer pick is still to be written, so only the last one can fail.
          if (saved === latest.current) throw error;
        }
      }
    },
    failed: t`Could not save`,
  });
  // An earlier server sends no style, and would drop a chosen one without an error.
  if (!bot.speakingStyle) return null;
  const name = t`Speaking style`;
  return (
    <PanelSection label={name}>
      <SettingsCard>
        <RadioGroup
          aria-label={name}
          value={save.pending ? picked : bot.speakingStyle}
          disabled={!canEdit}
          onValueChange={(style) => {
            latest.current = style;
            setPicked(style);
            save.run();
          }}
          className="gap-0"
        >
          {speakingStyleChoices().map(({ style, label, example }) => (
            <div key={style} className="flex min-h-12 items-center justify-between gap-3 py-2">
              <FieldLabel
                htmlFor={`${ids}-${style}`}
                className="flex-1 cursor-pointer flex-col items-start gap-0.5 font-normal text-foreground"
              >
                {label}
                <span className="text-body-sm text-muted-foreground">{example}</span>
              </FieldLabel>
              <RadioGroupItem id={`${ids}-${style}`} value={style} />
            </div>
          ))}
        </RadioGroup>
      </SettingsCard>
      <p className="mt-2 text-body-sm text-muted-foreground">
        <Trans>If its instructions ask for a way of speaking, that comes first.</Trans>
      </p>
    </PanelSection>
  );
}
