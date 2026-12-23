import { useLingui } from "@lingui/react/macro";
import type { Bot } from "@rakazo/contracts";
import { speakingStyleChoices } from "@rakazo/i18n/speaking-style";
import { useBotSetting } from "../../lib/bots/bot-setting";
import { SettingsGroup, SettingsRow } from "../settings/settings-group";
import { Checkmark } from "../ui/row-accessories";

export function useSpeakingStyleSetting(
  botId: string,
  bot: Bot | null,
  saveFailed: (failure: Error) => void,
) {
  const { t } = useLingui();
  const setting = useBotSetting(botId, "speakingStyle", bot?.speakingStyle ?? "default", {
    onFailed: saveFailed,
  });
  const disabled = bot?.canEdit === false;
  return {
    pending: setting.pending,
    // An earlier server sends no style, and would drop a chosen one without an error.
    rows: bot?.speakingStyle ? (
      <SettingsGroup
        label={t`Speaking style`}
        footer={t`If its instructions ask for a way of speaking, that comes first.`}
      >
        {speakingStyleChoices().map(({ style, label, example }) => (
          <SettingsRow
            key={style}
            title={label}
            detail={example}
            accessibilityRole="radio"
            accessibilityState={{ checked: style === setting.value, disabled }}
            disabled={disabled}
            dimmed={disabled}
            onPress={() => setting.set(style)}
            trailing={style === setting.value ? <Checkmark /> : null}
          />
        ))}
      </SettingsGroup>
    ) : null,
  };
}
