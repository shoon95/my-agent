import { useLingui } from "@lingui/react/macro";
import type { RoutineUpdateApproval } from "@rakazo/contracts";
import { routineApprovalRows } from "@rakazo/i18n/routine-approval";
import { fontWeight, typeScale } from "@rakazo/ui-tokens";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";
import { NativeSymbol } from "../native/native-symbol";

export function RoutineApprovalDetail({ review }: { review: RoutineUpdateApproval }) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const [open, setOpen] = useState(false);
  const secondary = { color: tokens.mutedForeground, ...typeScale.caption };
  return (
    <View style={styles.review}>
      {review.reason ? <Text style={secondary}>{review.reason}</Text> : null}
      {routineApprovalRows(review.changes).map(({ field, label, value, previous }, index) => (
        <View
          key={field}
          style={[
            styles.field,
            index > 0 && {
              borderTopWidth: StyleSheet.hairlineWidth,
              borderColor: tokens.border,
              paddingTop: 12,
            },
          ]}
        >
          {/* What the bot tells itself to do says nothing to most people. */}
          {field === "prompt" ? (
            <>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: open }}
                onPress={() => setOpen(!open)}
                style={styles.disclosure}
              >
                <NativeSymbol
                  ios={open ? "chevron.down" : "chevron.forward"}
                  android={open ? "chevron-down" : "chevron-forward"}
                  size={13}
                  color={tokens.foreground}
                />
                <Text style={[secondary, { color: tokens.foreground, flexShrink: 1 }]}>
                  {t`Details`}
                </Text>
              </Pressable>
              {open ? (
                <>
                  <Text style={[secondary, { color: tokens.foreground }]}>{value}</Text>
                  <Text style={secondary}>{t`Previous instructions`}</Text>
                  <Text style={secondary}>{previous}</Text>
                </>
              ) : null}
            </>
          ) : (
            <>
              <Text style={secondary}>{label}</Text>
              <Text
                style={{
                  ...typeScale.secondary,
                  color: tokens.foreground,
                  fontWeight: fontWeight.medium,
                }}
              >
                {value}
              </Text>
              <Text style={secondary}>{previous}</Text>
            </>
          )}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  review: { gap: 12, marginTop: 12 },
  field: { gap: 4 },
  disclosure: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 40 },
});
