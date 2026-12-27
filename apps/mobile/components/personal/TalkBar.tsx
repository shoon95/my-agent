import { mobileRadius, typeScale } from "@rakazo/ui-tokens";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { native, useMobileTokens } from "../../lib/native/native";
import { NativeSymbol } from "../native/native-symbol";
import { useAssistantChat } from "./assistant-chat";

/** 화면 아래에 늘 있는 막대. 내 비서의 대화를 연다. */
export function TalkBar() {
  const c = useMobileTokens();
  const chat = useAssistantChat();
  if (!chat) return null;
  return (
    <View style={[styles.bar, { borderColor: c.border }]}>
      <Pressable
        accessibilityRole="button"
        onPress={() => chat()}
        style={({ pressed }) => [
          styles.talk,
          { backgroundColor: native.groupedCell, opacity: pressed ? 0.7 : 1 },
        ]}
      >
        <NativeSymbol android="chatbubble-outline" ios="bubble.left" color={c.mutedForeground} />
        <Text style={[typeScale.body, { color: c.mutedForeground }]}>비서에게 말하기</Text>
      </Pressable>
    </View>
  );
}
const styles = StyleSheet.create({
  bar: { paddingHorizontal: 16, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth },
  talk: {
    minHeight: 48,
    borderRadius: mobileRadius.pill,
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
});
