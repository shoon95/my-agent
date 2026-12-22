import { useRouter } from "expo-router";
import { Text, View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";
import { NativeActionButton as Button } from "../native/native-action-button";

export function ConnectionVault() {
  const router = useRouter();
  const c = useMobileTokens();
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text style={{ flex: 1, color: c.foreground, fontSize: 17, fontWeight: "600" }}>
          개인 금고
        </Text>
        <Button
          label="항목과 사용 기록"
          fill={false}
          prominence="secondary"
          onPress={() => router.push("/vault")}
        />
      </View>
      <Text style={{ color: c.mutedForeground, fontSize: 14, lineHeight: 21 }}>
        채팅에 입력하지 않고 금고에 직접 저장하세요. 사용할 봇과 승인 설정을 확인해 주세요.
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {(
          [
            ["login", "사이트 로그인 저장"],
            ["card", "카드 저장"],
            ["contact", "연락처 저장"],
          ] as const
        ).map(([add, label]) => (
          <Button
            key={add}
            label={label}
            fill={false}
            prominence="secondary"
            onPress={() => router.push({ pathname: "/vault", params: { add } })}
          />
        ))}
      </View>
    </View>
  );
}
