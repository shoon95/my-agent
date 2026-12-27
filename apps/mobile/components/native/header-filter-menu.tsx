import { MenuView } from "@expo/ui/community/menu";
import { View } from "react-native";
import { useMobileTokens, useResolvedAppearance } from "../../lib/native/native";
import type {
  ScreenHeaderIconActionProps,
  ScreenHeaderMenuProps,
} from "../../lib/navigation/screen-header";
import { GlassIconButton } from "./glass-icon-button";
import { NativeSymbol } from "./native-symbol";

/** 손가락으로 누르기 쉬운 크기. */
const target = { width: 44, height: 44, alignItems: "center", justifyContent: "center" } as const;

/** Header filter menu trigger for Android and pre-iOS 26 (iOS 26 uses native bar menu items). */
export function HeaderFilterMenuFallback({ label, items, onSelect }: ScreenHeaderMenuProps) {
  const appearance = useResolvedAppearance();
  return (
    <MenuView
      actions={items.map((item) => ({
        id: item.id,
        title: item.label,
        ...(item.selected !== undefined
          ? { state: item.selected ? ("on" as const) : ("off" as const) }
          : {}),
      }))}
      colorScheme={appearance}
      onPressAction={({ nativeEvent }) => onSelect(nativeEvent.event)}
      title={label}
    >
      <View accessible accessibilityLabel={label} accessibilityRole="button" style={target}>
        <NativeSymbol ios="line.3.horizontal.decrease.circle" android="filter-outline" size={20} />
      </View>
    </MenuView>
  );
}

/** Header add button fallback for Android and pre-iOS 26. */
export function HeaderAddButtonFallback({ label, disabled, onPress }: ScreenHeaderIconActionProps) {
  const tokens = useMobileTokens();
  return (
    <GlassIconButton
      accessibilityLabel={label}
      android="add"
      disabled={disabled}
      ios="plus"
      onPress={onPress}
      size={44}
      iconSize={22}
      color={tokens.foreground}
    />
  );
}

/** Header overflow menu fallback for Android and pre-iOS 26. */
export function HeaderMoreMenuFallback({ label, items, onSelect }: ScreenHeaderMenuProps) {
  const appearance = useResolvedAppearance();
  return (
    <MenuView
      actions={items.map((item) => ({
        id: item.id,
        title: item.label,
        ...(item.selected !== undefined
          ? { state: item.selected ? ("on" as const) : ("off" as const) }
          : {}),
        ...(item.destructive ? { attributes: { destructive: true } } : {}),
      }))}
      colorScheme={appearance}
      onPressAction={({ nativeEvent }) => onSelect(nativeEvent.event)}
      title={label}
    >
      <View accessible accessibilityLabel={label} accessibilityRole="button" style={target}>
        <NativeSymbol ios="ellipsis.circle" android="ellipsis-horizontal" size={20} />
      </View>
    </MenuView>
  );
}
