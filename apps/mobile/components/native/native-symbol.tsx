import Ionicons from "@react-native-vector-icons/ionicons";
import { MaterialDesignIcons } from "@react-native-vector-icons/material-design-icons";
import type { SymbolWeight } from "expo-symbols";
import { SymbolView } from "expo-symbols";
import type { ComponentProps } from "react";
import type { ColorValue } from "react-native";
import { useMobileTokens } from "../../lib/native/native";

/** An Ionicons name, or a Material Design icon for glyphs Ionicons lacks. */
type FontIconName =
  | ComponentProps<typeof Ionicons>["name"]
  | { material: ComponentProps<typeof MaterialDesignIcons>["name"] };

/** 글꼴의 글자로 그리는 아이콘. 숨기지 않으면 안드로이드가 줄이나 단추의 이름에 그 글자까지 붙여 읽는다. */
export function FontIcon({
  name,
  ...look
}: {
  name: FontIconName;
  size: number;
  color: ColorValue;
}) {
  return typeof name === "string" ? (
    <Ionicons name={name} {...look} importantForAccessibility="no" />
  ) : (
    <MaterialDesignIcons name={name.material} {...look} importantForAccessibility="no" />
  );
}

export function NativeSymbol({
  ios,
  android,
  size = 18,
  color,
  weight = "medium",
}: {
  ios: string;
  android: FontIconName;
  size?: number;
  weight?: SymbolWeight;
  color?: ColorValue;
}) {
  const tokens = useMobileTokens();
  const tint = color ?? tokens.foreground;
  return (
    <SymbolView
      name={ios as never}
      size={size}
      tintColor={tint}
      weight={weight}
      resizeMode="scaleAspectFit"
      fallback={<FontIcon name={android} size={size} color={tint} />}
    />
  );
}
