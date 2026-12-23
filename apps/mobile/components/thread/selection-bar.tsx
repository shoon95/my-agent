import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import type { ViewStyle } from "react-native";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { mobileTokens } from "../../lib/appearance/appearance";
import { GlassSurface } from "../native/glass-surface";

/** Replaces the composer while messages are being chosen to copy together. */
export function SelectionBar({
  count,
  onCancel,
  onCopy,
}: {
  count: number;
  onCancel: () => void;
  onCopy: () => void;
}) {
  const { t } = useLingui();
  return (
    <SelectionBarFrame count={count} onCancel={onCancel}>
      <SelectionBarButton label={t`Copy`} strong disabled={count === 0} onPress={onCopy} />
    </SelectionBarFrame>
  );
}

/** Cancel, how many are chosen, and beside them the buttons that act on those. */
export function SelectionBarFrame({
  count,
  busy = false,
  onCancel,
  style,
  children,
}: {
  count: number;
  /** An action on the chosen ones is under way. */
  busy?: boolean;
  onCancel: () => void;
  style?: ViewStyle;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const tokens = mobileTokens();
  return (
    <GlassSurface
      style={{
        marginTop: 12,
        borderRadius: 999,
        paddingHorizontal: 20,
        paddingVertical: 8,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
        ...style,
      }}
      fallbackStyle={{
        borderRadius: 14,
        borderWidth: 1,
        borderColor: tokens.glassStroke,
        backgroundColor: tokens.glassFill,
      }}
    >
      <SelectionBarButton label={t`Cancel`} disabled={busy} onPress={onCancel} />
      <View style={{ flexShrink: 1 }}>
        {busy ? (
          <ActivityIndicator color={tokens.mutedForeground} />
        ) : (
          <Text numberOfLines={1} style={{ color: tokens.mutedForeground, fontSize: 15 }}>
            {t`${plural(count, { one: "# selected", other: "# selected" })}`}
          </Text>
        )}
      </View>
      {children}
    </GlassSurface>
  );
}

export function SelectionBarButton({
  label,
  strong,
  disabled = false,
  onPress,
}: {
  label: string;
  strong?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={8}
      onPress={onPress}
      style={{ minHeight: 44, justifyContent: "center", opacity: disabled ? 0.4 : 1 }}
    >
      <Text
        style={{
          color: mobileTokens().foreground,
          fontSize: 17,
          fontWeight: strong ? "600" : undefined,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}
