import { mainBot } from "@rakazo/core";
import { useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, ActivityIndicator, Alert } from "react-native";
import { useMobileTokens } from "../../lib/native/native";
import { accountRpcQuery, refreshRpcQueries, rpcQuery, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { personalGoogle } from "../../lib/integrations/personal-google";
import { mailReviewPrompt } from "../../lib/integrations/mail-review.prompt";
import {
  isMyMailReview,
  mailReviewName as reviewName,
  useRunningMailReviews,
} from "../../lib/integrations/mail-reviews";
import { finishMcpSignIn, signInToMcpServer } from "../../lib/integrations/mcp-oauth";
import { PluginIcon } from "../integrations/plugin-icon";
import { NativeActionButton } from "../native/native-action-button";

function MailReview({
  botId,
  spaceId,
  name,
  connected,
  reviews,
  blocksMain,
}: {
  botId: string;
  spaceId?: string;
  name: string;
  connected: boolean;
  reviews: { ready: boolean; failed: boolean };
  /** This bot still runs the check, so the person's main bot cannot start its own. */
  blocksMain: boolean;
}) {
  const c = useMobileTokens();
  const routines = useScreenQuery(rpcQuery("routines/list", { botId }, spaceId));
  const saved = routines.data?.find(
    (item) => isMyMailReview(item) && item.prompt === mailReviewPrompt,
  );
  const toggle = useSave({
    target: spaceId ? { scope: "space", spaceId } : undefined,
    save: async (_: void, send) => {
      if (saved) return send("routines/update", { routineId: saved.id, active: !saved.active });
      const latest = await send("routines/list", { botId });
      if (latest.some(isMyMailReview)) return;
      return send("routines/create", {
        botId,
        name: reviewName,
        prompt: mailReviewPrompt,
        crons: ["0 9,13,17,21 * * *"],
        timezone: "Asia/Seoul",
        notify: true,
        active: true,
        inChat: true,
        rememberItems: true,
        sendToMessagingApp: false,
      });
    },
    onSaved: () =>
      Promise.all([
        refreshRpcQueries("routines/list"),
        refreshRpcQueries("routines/listForMentions"),
      ]),
  });
  if (!saved && !connected) return null;
  const conflict = !saved && routines.data?.some(isMyMailReview);
  return (
    <View style={[styles.panel, { borderColor: c.border }]}>
      <Text style={[styles.name, { color: c.foreground }]}>{reviewName}</Text>
      <Text style={[styles.body, { color: c.mutedForeground }]}>
        매일 한국 시간 9시 · 13시 · 17시 · 21시에 연결된 메일과 일정을 확인해요. 결과는 {name}의
        대화에 남고 모델 사용량이 들어요.
      </Text>
      {blocksMain ? (
        <Text style={[styles.body, { color: c.mutedForeground }]}>
          지금은 이 봇이 맡고 있어요. 다른 비서에게 맡기려면 먼저 꺼 주세요.
        </Text>
      ) : null}
      {conflict ? (
        <Text style={{ color: c.mutedForeground }}>
          같은 이름의 작업이 있어요. 봇의 루틴에서 확인해 주세요.
        </Text>
      ) : (
        <NativeActionButton
          label={saved?.active ? "자동 확인 끄기" : "하루 네 번 확인하기"}
          disabled={
            toggle.pending ||
            !routines.isSuccess ||
            routines.isFetching ||
            !reviews.ready ||
            (!saved?.active && !connected)
          }
          onPress={() => {
            if (saved?.active) return toggle.run();
            Alert.alert(
              reviewName,
              name + " 대화를 볼 수 있는 사람에게 결과가 보여요. 개인용으로 쓰는 봇에만 켜 주세요.",
              [
                { text: "취소", style: "cancel" },
                { text: "켜기", onPress: () => toggle.run() },
              ],
            );
          }}
        />
      )}
      {toggle.error || routines.isError || reviews.failed ? (
        <Text style={{ color: c.destructive }}>
          루틴 상태를 확인할 수 없어요. 다시 열어 주세요.
        </Text>
      ) : null}
    </View>
  );
}
export function GoogleConnections() {
  const c = useMobileTokens();
  const router = useRouter();
  const list = useScreenQuery(rpcQuery("mcp/servers/list"));
  const bots = useScreenQuery(rpcQuery("bots/list")).data;
  const me = useScreenQuery(accountRpcQuery("me")).data;
  const only = !me?.mainBotId && bots?.length === 1 ? bots[0] : undefined;
  const main = me && bots && (mainBot(bots, me.mainBotId) ?? only);
  // The bots above are this Space's, and the one chosen may be in another.
  const mainId = me?.mainBotId ?? main?.id;
  const reviews = useRunningMailReviews();
  const reviewers = reviews.running.length ? reviews.running : main ? [main] : [];
  const [notice, setNotice] = useState("");
  const attempt = useRef<AbortController | null>(null);
  useEffect(() => () => attempt.current?.abort(), []);
  const connect = useSave({
    sensitive: true,
    save: async (
      { preset, id }: { preset: (typeof personalGoogle)[number]; id?: string },
      send,
    ) => {
      setNotice("");
      attempt.current?.abort();
      const ctl = new AbortController();
      attempt.current = ctl;
      const started = id
        ? null
        : await send("mcp/servers/connect", {
            name: preset.name,
            endpoint: preset.url,
            client: "mobile",
            offerSetup: true,
          });
      if (ctl.signal.aborted) return "";
      if (started?.setupRequired) return "서버에서 Google 연결을 준비하고 있어요.";
      const result = started
        ? await finishMcpSignIn(send, started.signIn, ctl.signal)
        : await signInToMcpServer(send, id!, preset.url, ctl.signal);
      if (ctl.signal.aborted) return "";
      if (result === "connected" || result === "already_connected")
        return preset.name + " 연결을 마쳤어요.";
      if (result === "cancelled") return "연결을 취소했어요.";
      return "Google 로그인을 다시 시도해 주세요.";
    },
    onSaved: (message) => {
      setNotice(message);
      void refreshRpcQueries("connections/list");
      return refreshRpcQueries("mcp/servers/list");
    },
  });
  const rows = personalGoogle.map((preset) => ({
    preset,
    server: list.data?.find((r) => r.endpoint === preset.url && !r.organization && !r.accountOfId),
  }));
  return (
    <>
      <Text style={[styles.body, { color: c.mutedForeground }]}>
        필요한 서비스만 선택하세요. Google에서 계정과 권한을 확인하면 이 화면으로 돌아와요.
      </Text>
      {list.isPending ? (
        <ActivityIndicator />
      ) : list.isError ? (
        <NativeActionButton label="연결 상태 다시 확인" onPress={() => void list.refetch()} />
      ) : (
        rows.map(({ preset, server }) => {
          const connected = server?.oauthStatus === "connected";
          const manage = server && (connected || !server.enabled || server.manageable === false);
          return (
            <View key={preset.id} style={[styles.panel, { borderColor: c.border }]}>
              <View style={styles.row}>
                <PluginIcon name={preset.name} logo={preset.logo} site={preset.site} size={38} />
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={[styles.name, { color: c.foreground }]}>
                    {preset.name.replace("Calendar", "캘린더").replace("Drive", "드라이브")}
                  </Text>
                  <Text
                    style={{
                      color: connected && server.enabled ? c.success : c.mutedForeground,
                      fontSize: 13,
                    }}
                  >
                    {server && !server.enabled
                      ? "사용 중지"
                      : connected
                        ? "연결됨"
                        : server?.oauthStatus === "reconnect"
                          ? "로그인 필요"
                          : "연결 안 됨"}
                  </Text>
                </View>
                <NativeActionButton
                  fill={false}
                  prominence={manage ? "secondary" : "primary"}
                  label={manage ? "관리" : server?.oauthStatus === "reconnect" ? "재연결" : "연결"}
                  disabled={connect.pending || list.isFetching}
                  onPress={() => {
                    if (manage)
                      return router.push({ pathname: "/mcp-server", params: { id: server.id } });
                    connect.run({ preset, id: server?.id });
                  }}
                />
              </View>
              <Text style={[styles.body, { color: c.mutedForeground }]}>{preset.detail}</Text>
            </View>
          );
        })
      )}
      {connect.pending ? <ActivityIndicator /> : null}
      {notice || connect.error ? (
        <Text
          accessibilityLiveRegion="polite"
          style={{ color: connect.error ? c.destructive : c.foreground }}
        >
          {connect.error
            ? "연결하지 못했어요. 테스트에 등록한 Google 계정으로 다시 시도해 주세요."
            : notice}
        </Text>
      ) : null}
      <Text style={[styles.body, { color: c.mutedForeground }]}>
        연결한 자료는 요청을 처리하는 봇과 AI 모델이 사용할 수 있어요. 연결 해제는 관리에서 할 수
        있어요.
      </Text>
      {reviewers.map((bot) => (
        <MailReview
          key={bot.id}
          botId={bot.id}
          spaceId={bot.spaceId}
          name={bot.name}
          reviews={reviews}
          blocksMain={reviews.running.length > 0 && Boolean(mainId) && bot.id !== mainId}
          connected={rows.some(
            ({ preset, server }) =>
              preset.id !== "google-drive" && server?.enabled && server.oauthStatus === "connected",
          )}
        />
      ))}
      <NativeActionButton
        prominence="secondary"
        label="다른 앱과 계정 관리"
        onPress={() => router.push("/integrations")}
      />
    </>
  );
}
const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  panel: { padding: 16, gap: 12, borderWidth: StyleSheet.hairlineWidth, borderRadius: 20 },
  name: { fontSize: 16, fontWeight: "600" },
  body: { fontSize: 14, lineHeight: 21 },
});
