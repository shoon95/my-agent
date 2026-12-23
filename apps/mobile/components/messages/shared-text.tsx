import { useLingui } from "@lingui/react/macro";
import { typeScale } from "@rakazo/ui-tokens";
import type { ReactNode } from "react";
import { Text, View } from "react-native";

/** Sets text the person shared from another app apart from what they wrote themselves. */
export function SharedText({ color, children }: { color: string; children: ReactNode }) {
  const { t } = useLingui();
  return (
    <View style={{ gap: 4, borderStartWidth: 2, borderStartColor: color, paddingStart: 10 }}>
      <Text style={{ color, opacity: 0.8, ...typeScale.footnote }}>{t`Shared text`}</Text>
      {children}
    </View>
  );
}
