import { useRouter } from "expo-router";
import { Pressable, Text, View, StyleSheet } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useMobileTokens } from "../../lib/native/native";
import { NativeSymbol } from "../native/native-symbol";

const tabs = [
  ["chats", "대화", "chatbubbles-outline", "bubble.left.and.bubble.right"],
  ["today", "오늘", "sunny-outline", "sun.max"],
  ["meetings", "회의", "videocam-outline", "video"],
  ["goals", "목표", "flag-outline", "flag"],
  ["connections", "연결", "grid-outline", "square.grid.2x2"],
] as const;
type Page = (typeof tabs)[number][0];

export function PersonalTabs({ current }: { current: Page }) {
  const router = useRouter();
  const inset = useSafeAreaInsets();
  const t = useMobileTokens();
  function show(section: Page) {
    if (section === current) return;
    if (section === "chats") return router.dismissTo("/");
    if (section === "meetings") return router.push("/moa");
    if (current === "chats") return router.push({ pathname: "/today", params: { section } });
    if (current === "meetings") return router.replace({ pathname: "/today", params: { section } });
    router.setParams({ section });
  }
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
            onPress={() => show(id)}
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
