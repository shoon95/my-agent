import { Host, Switch } from "@expo/ui/jetpack-compose";
import { alpha } from "@expo/ui/jetpack-compose/modifiers";
import { tokensForAppearance } from "@rakazo/ui-tokens";
import { Pressable, StyleSheet, View } from "react-native";
import { systemGreen, useResolvedAppearance } from "../../lib/native/native";
import type { NativeSwitchProps } from "../../lib/native/native-controls";

/** Loaded only when the running Android binary has the Compose host and switch. */
export default function ComposeSwitch({
  value,
  onValueChange,
  disabled,
  accessibilityLabel,
  accessibilityHint,
  trackColor,
  thumbColor,
  tintColor,
}: NativeSwitchProps) {
  const scheme = useResolvedAppearance();
  const tokens = tokensForAppearance(scheme);
  const checkedTrack = trackColor?.true ?? tintColor ?? systemGreen(scheme);
  const checkedThumb = thumbColor ?? tokens.faviconPlate;
  const uncheckedTrack = trackColor?.false ?? tokens.secondary;
  const uncheckedBorder = scheme === "light" ? tokens.ring : "transparent";
  // 바탕과 비슷한 밝은 회색이면 손잡이가 안 보여 빈 스위치로 읽힌다. 테두리와 같은 색으로 또렷하게 한다.
  const uncheckedThumb = thumbColor ?? (scheme === "dark" ? tokens.mutedForeground : tokens.ring);

  return (
    // Expo UI's description modifier exposes a separate node from Material's toggle state.
    // Own one accessible switch and hide Compose descendants from accessibility services.
    <View style={{ flexShrink: 0 }}>
      <View importantForAccessibility="no-hide-descendants" pointerEvents="none">
        {/* Leave room for track rounding without increasing the row's height. */}
        <Host colorScheme={scheme} style={{ width: 56, height: 32, flexShrink: 0 }}>
          <Switch
            // SwitchContent reads props.value directly; SyncSwitch mutates native state first.
            value={value}
            enabled={!disabled}
            colors={{
              checkedTrackColor: checkedTrack,
              checkedThumbColor: checkedThumb,
              checkedBorderColor: "transparent",
              uncheckedTrackColor: uncheckedTrack,
              uncheckedThumbColor: uncheckedThumb,
              uncheckedBorderColor: uncheckedBorder,
              disabledCheckedTrackColor: checkedTrack,
              disabledCheckedThumbColor: checkedThumb,
              disabledCheckedBorderColor: "transparent",
              disabledUncheckedTrackColor: uncheckedTrack,
              disabledUncheckedThumbColor: uncheckedThumb,
              disabledUncheckedBorderColor: uncheckedBorder,
            }}
            modifiers={[alpha(disabled ? 0.38 : 1)]}
          />
        </Host>
      </View>
      {/* 그림을 감싸지 않고 위에 덮는다. 손가락으로 짚으면 안드로이드는 안쪽 칸이 낭독기에 알린다고 보고
          감싼 스위치는 알리지 않는데, 누를 수 없게 한 안쪽 칸도 알리지 않아 아무것도 읽지 않는다. */}
      <Pressable
        accessible
        accessibilityRole="switch"
        accessibilityLabel={accessibilityLabel}
        accessibilityHint={accessibilityHint}
        accessibilityState={{ checked: value, disabled: !!disabled }}
        disabled={disabled}
        onPress={disabled ? undefined : () => onValueChange(!value)}
        style={StyleSheet.absoluteFill}
      />
    </View>
  );
}
