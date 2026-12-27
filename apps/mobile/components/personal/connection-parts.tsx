import { mobileRadius } from "@rakazo/ui-tokens";
import { StyleSheet, View } from "react-native";
import { personalGoogle } from "../../lib/integrations/personal-google";
import { useMobileTokens } from "../../lib/native/native";
import { PluginIcon } from "../integrations/plugin-icon";
import { NativeSymbol } from "../native/native-symbol";
import type { ConnectionId } from "./connection-services";

const ICON = 36;
const symbols = {
  alerts: ["bell", "notifications-outline"],
  birthdays: ["gift", "gift-outline"],
  phone: ["iphone", "phone-portrait-outline"],
  people: ["person.2", "people-outline"],
  vault: ["key", "key-outline"],
  more: ["square.grid.2x2", "apps-outline"],
  ask: ["bubble.left", "chatbubble-outline"],
} as const;

export function ServiceIcon({ id }: { id: ConnectionId | keyof typeof symbols }) {
  const c = useMobileTokens();
  const google = personalGoogle.find((item) => item.id === id);
  if (google)
    return <PluginIcon name={google.name} logo={google.logo} site={google.site} size={ICON} />;
  if (id === "naver") return <PluginIcon name="네이버" site="https://www.naver.com" size={ICON} />;
  const [ios, android] = symbols[id as keyof typeof symbols];
  return (
    <View style={[styles.icon, { backgroundColor: c.muted }]}>
      <NativeSymbol ios={ios} android={android} size={20} color={c.foreground} />
    </View>
  );
}

/** 연결했으면 체크, 아니면 더하기. 뜻은 줄의 접근성 이름이 말한다. */
export function Mark({ on }: { on: boolean }) {
  const c = useMobileTokens();
  const [ios, android] = on
    ? (["checkmark.circle.fill", "checkmark-circle"] as const)
    : (["plus.circle", "add-circle-outline"] as const);
  const color = on ? c.success : c.mutedForeground;
  return <NativeSymbol ios={ios} android={android} size={24} color={color} />;
}

const styles = StyleSheet.create({
  icon: {
    width: ICON,
    height: ICON,
    borderRadius: mobileRadius.input,
    alignItems: "center",
    justifyContent: "center",
  },
});
