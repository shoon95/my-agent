import { useRouter } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useMobileTokens } from "../../lib/native/native";
import type { PersonalTab } from "../../lib/navigation/personal-tabs";
import { openPersonalTab } from "../../lib/navigation/personal-tabs";
import { NativeSymbol } from "../native/native-symbol";

const tabs = [
  ["chats", "대화", "chatbubbles-outline", "bubble.left.and.bubble.right"],
  ["today", "오늘", "sunny-outline", "sun.max"],
  ["meetings", "회의", "videocam-outline", "video"],
  ["goals", "목표", "flag-outline", "flag"],
  ["connections", "연결", "grid-outline", "square.grid.2x2"],
] as const;

export function PersonalTabs({ current }: { current: PersonalTab }) {
  const router = useRouter();
  const inset = useSafeAreaInsets();
  const t = useMobileTokens();
  return (
    <View
      accessibilityRole="tablist"
      style={{
        flexDirection: "row",
        paddingLeft: inset.left,
        paddingRight: inset.right,
        paddingBottom: Math.max(inset.bottom, 4),
        backgroundColor: t.background,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderColor: t.border,
      }}
    >
      {tabs.map(([id, label, android, ios]) => {
        const selected = current === id;
        const color = selected ? t.foreground : t.mutedForeground;
        return (
          <Pressable
            key={id}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={label}
            onPress={() => openPersonalTab(router, current, id)}
            style={({ pressed }) => ({
              flex: 1,
              alignItems: "center",
              paddingVertical: 9,
              gap: 4,
              opacity: pressed ? 0.6 : 1,
            })}
          >
            <NativeSymbol size={22} color={color} android={android} ios={ios} />
            <Text style={{ color, fontWeight: selected ? "700" : "500", fontSize: 12 }}>
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
