import type { Directions } from "@rakazo/contracts";
import { directionsLines } from "@rakazo/i18n/directions";
import { typeScale } from "@rakazo/ui-tokens";
import { Pressable, Text, View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";
import { openDirections } from "../../lib/platform/open-url";
import { NativeSymbol } from "../native/native-symbol";
import type { MessageActionProps } from "../thread/message-bubble";
import { ThreadCard } from "./ThreadCard";

/** 길찾기 단추. 누르면 폰의 지도 앱이나 웹 지도가 열린다. */
export function DirectionsCard({
  directions,
  actionProps,
}: {
  directions: Directions;
  actionProps: MessageActionProps;
}) {
  const tokens = useMobileTokens();
  return (
    <Pressable
      {...actionProps}
      accessibilityRole="button"
      onPress={() => void openDirections(directions)}
      style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}
    >
      <ThreadCard
        surface="card"
        bordered
        style={{ flexDirection: "row", alignItems: "center", gap: 12 }}
      >
        <NativeSymbol ios="mappin.and.ellipse" android="location-outline" size={22} />
        {/* 이름과 화면의 글 방향이 달라도 줄이 모두 한쪽에서 시작한다. */}
        <View style={{ flex: 1, gap: 2, alignItems: "flex-start" }}>
          <Text style={{ ...typeScale.cardTitle, color: tokens.foreground }}>
            {directions.destination}
          </Text>
          {directionsLines(directions).map((line) => (
            <Text key={line} style={{ ...typeScale.caption, color: tokens.mutedForeground }}>
              {line}
            </Text>
          ))}
        </View>
      </ThreadCard>
    </Pressable>
  );
}
