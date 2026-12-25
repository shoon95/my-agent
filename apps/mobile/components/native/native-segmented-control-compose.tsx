import {
  Host,
  SegmentedButton,
  SingleChoiceSegmentedButtonRow,
  Text,
} from "@expo/ui/jetpack-compose";
import { alpha, fillMaxWidth, height, weight } from "@expo/ui/jetpack-compose/modifiers";
import { MAX_FONT_SCALE } from "@rakazo/ui-tokens";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { useMobileTokens, useResolvedAppearance } from "../../lib/native/native";
import type { NativeSegmentedControlProps } from "../../lib/native/native-controls";

/** Loaded only after the running binary's Compose views have been checked. */
export default function ComposeSegmentedControl<T extends string>({
  accessibilityLabel,
  value,
  onChange,
  options,
  disabled = false,
}: NativeSegmentedControlProps<T>) {
  const tokens = useMobileTokens();
  const scheme = useResolvedAppearance();
  const { fontScale } = useWindowDimensions();
  // Compose의 글에는 앱의 글자 크기 상한이 걸리지 않는다. 같은 상한까지만 키우고 단추도 그만큼 높인다.
  const textScale = Math.min(fontScale, MAX_FONT_SCALE);
  const rowHeight = 40 * Math.max(textScale, 1);
  const selectedFill = scheme === "light" ? tokens.accent : tokens.chatUser;
  const colors = {
    activeContainerColor: selectedFill,
    inactiveContainerColor: "transparent",
    activeContentColor: tokens.foreground,
    inactiveContentColor: tokens.mutedForeground,
    activeBorderColor: tokens.border,
    inactiveBorderColor: tokens.border,
    disabledActiveContainerColor: selectedFill,
    disabledInactiveContainerColor: "transparent",
    disabledActiveContentColor: tokens.foreground,
    disabledInactiveContentColor: tokens.mutedForeground,
    disabledActiveBorderColor: tokens.border,
    disabledInactiveBorderColor: tokens.border,
  };
  return (
    <View style={{ alignSelf: "stretch", height: rowHeight }}>
      <View importantForAccessibility="no-hide-descendants" pointerEvents="none">
        <Host colorScheme={scheme} seedColor={tokens.foreground} style={{ height: rowHeight }}>
          <SingleChoiceSegmentedButtonRow
            modifiers={[fillMaxWidth(), height(rowHeight), alpha(disabled ? 0.38 : 1)]}
          >
            {options.map((option) => (
              <SegmentedButton
                key={option.value}
                selected={value === option.value}
                enabled={!disabled}
                colors={colors}
                modifiers={[weight(1)]}
                onClick={() => {
                  if (!disabled) onChange(option.value);
                }}
              >
                <SegmentedButton.Label>
                  <Text
                    maxLines={1}
                    softWrap={false}
                    overflow="clip"
                    style={{ fontSize: (14 * textScale) / fontScale }}
                  >
                    {option.label}
                  </Text>
                </SegmentedButton.Label>
              </SegmentedButton>
            ))}
          </SingleChoiceSegmentedButtonRow>
        </Host>
      </View>
      {/* Expo's semantics modifier cannot merge or clear the Material and label nodes.
            Own a single labeled radio per segment, including the group name, as on the switch. */}
      <View style={[StyleSheet.absoluteFill, { flexDirection: "row" }]}>
        {options.map((option) => (
          <Pressable
            key={option.value}
            accessible
            accessibilityRole="radio"
            accessibilityLabel={`${accessibilityLabel}, ${option.label}`}
            accessibilityState={{
              checked: value === option.value,
              selected: value === option.value,
              disabled,
            }}
            disabled={disabled}
            onPress={() => {
              if (!disabled) onChange(option.value);
            }}
            style={{ flex: 1 }}
          />
        ))}
      </View>
    </View>
  );
}
