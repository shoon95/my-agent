import { mainBot } from "@rakazo/core";
import { useRouter } from "expo-router";
import { useState } from "react";
import { ActivityIndicator, Pressable, Text, TextInput, View } from "react-native";
import { useMobileTokens, useResolvedAppearance } from "../../lib/native/native";
import { presentMessageActionSheet } from "../../lib/messages/message-action-sheet";
import { usePagedPages } from "../../lib/pages/use-paged-pages";
import { accountRpcQuery, rpcQuery } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { NativeActionButton as Button } from "../native/native-action-button";
import { NativeSymbol } from "../native/native-symbol";
import { AskBotButton } from "../bots/ask-bot-button";
import { starters, miniAppRequest } from "./mini-apps.prompt";

export function MiniApps() {
  const tokens = useMobileTokens();
  const colorScheme = useResolvedAppearance();
  const [selection, select] = useState("");
  const me = useScreenQuery(accountRpcQuery("me"));
  const query = useScreenQuery(rpcQuery("bots/list"));
  const bots = (query.data ?? []).filter(
    (b) => !b.archivedAt && !b.spawnKey?.startsWith("personal:naver:"),
  );
  const bot = bots.find((b) => b.id === selection) ?? mainBot(bots, me.data?.mainBotId) ?? bots[0];
  if (query.isPending || me.isPending) return <ActivityIndicator />;
  if (!bot) {
    return query.isError ? (
      <Button label="봇 다시 불러오기" onPress={() => void query.refetch()} />
    ) : (
      <Text style={{ color: tokens.mutedForeground }}>대화할 봇을 먼저 만들어 주세요.</Text>
    );
  }
  return (
    <>
      <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
        <Text
          style={{ color: tokens.foreground, fontSize: 21, fontWeight: "600", flex: 1 }}
          numberOfLines={1}
        >
          {bot.name}
        </Text>
        {bots.length > 1 ? (
          <Button
            label="봇 변경"
            fill={false}
            prominence="plain"
            onPress={() =>
              presentMessageActionSheet({
                title: "봇 선택",
                cancel: "취소",
                more: "더 보기",
                colorScheme,
                actions: bots.map((b) => ({ text: b.name, onPress: () => select(b.id) })),
              })
            }
          />
        ) : null}
      </View>
      <BotApps key={bot.id} botId={bot.id} />
    </>
  );
}

function BotApps({ botId }: { botId: string }) {
  const { listed, refresh } = usePagedPages({ botId });
  const c = useMobileTokens();
  const router = useRouter();
  const [request, setRequest] = useState("");
  const fg = { color: c.foreground };
  const dim = { color: c.mutedForeground, lineHeight: 21 };
  const line = { borderRadius: 16, borderWidth: 1, borderColor: c.border, padding: 14 };
  return (
    <>
      <Text style={dim}>
        체크한 항목과 메모는 내 기기에서 이어서 볼 수 있어요. 바꾸고 싶은 부분은 대화로 알려 주세요.
      </Text>
      {listed.status === "loading" ? (
        <ActivityIndicator />
      ) : listed.status === "error" ? (
        <Button label="페이지 다시 불러오기" onPress={() => refresh()} />
      ) : listed.items.length ? (
        <>
          <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
            <Text style={[fg, { fontSize: 17, fontWeight: "600", flex: 1 }]}>저장된 페이지</Text>
            <Button
              label="전체 보기"
              prominence="plain"
              fill={false}
              onPress={() => router.push({ pathname: "/pages", params: { botId } })}
            />
          </View>
          {listed.items.map((page) => (
            <Pressable
              key={page.id}
              accessibilityRole="button"
              onPress={() => router.push({ pathname: "/page", params: { pageId: page.id } })}
              style={[line, { flexDirection: "row", alignItems: "center", gap: 12 }]}
            >
              <NativeSymbol ios="square.grid.2x2" android="apps-outline" size={22} color={c.link} />
              <Text style={[fg, { flex: 1, fontSize: 16 }]}>{page.title}</Text>
              <NativeSymbol
                ios="chevron.right"
                android="chevron-forward"
                size={16}
                color={c.mutedForeground}
              />
            </Pressable>
          ))}
        </>
      ) : null}
      <Text style={[fg, { fontSize: 18, fontWeight: "600" }]}>어떤 도구를 만들까요?</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {starters.map(([title, prompt]) => (
          <Button
            key={title}
            label={title}
            fill={false}
            prominence="secondary"
            onPress={() => setRequest(prompt)}
          />
        ))}
      </View>
      <TextInput
        multiline
        textAlignVertical="top"
        style={[line, fg, { minHeight: 104, fontSize: 16, lineHeight: 23 }]}
        maxLength={1500}
        accessibilityLabel="미니앱 설명"
        placeholder="예를 들어 매주 책 읽은 날을 체크하고 싶어"
        placeholderTextColor={c.mutedForeground}
        value={request}
        onChangeText={setRequest}
      />
      {request.trim() ? (
        <AskBotButton botId={botId} label="대화에서 요청하기" prompt={miniAppRequest(request)} />
      ) : null}
      <Text style={dim}>
        대화에서 요청을 확인하고 보내면 봇이 페이지를 만들어요. 이 봇의 대화를 볼 수 있는 사람에게도
        내용이 보일 수 있어요.
      </Text>
    </>
  );
}
