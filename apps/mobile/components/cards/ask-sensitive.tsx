import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { SensitiveMention } from "@rakazo/contracts";
import { sensitiveKindLabel, sensitiveNotice } from "@rakazo/i18n/approval-action";
import { fontWeight, typeScale } from "@rakazo/ui-tokens";
import { Text, View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";

/** The private details an action would send, named and masked, under its approval card's title. */
export function AskSensitive({ found, more }: { found: SensitiveMention[]; more?: number }) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  return (
    <View style={{ marginTop: 8, gap: 2 }}>
      <Text
        style={{ color: tokens.foreground, ...typeScale.secondary, fontWeight: fontWeight.medium }}
      >
        {sensitiveNotice()}
      </Text>
      {found.map(({ kind, masked }, index) => (
        // Two passwords look the same masked, so their place is their key.
        <Text key={index} style={{ color: tokens.mutedForeground, ...typeScale.secondary }}>
          {`${sensitiveKindLabel(kind)} ${masked}`}
        </Text>
      ))}
      {more ? (
        <Text style={{ color: tokens.mutedForeground, ...typeScale.secondary }}>
          {t`${ph({ count: more })} more`}
        </Text>
      ) : null}
    </View>
  );
}
