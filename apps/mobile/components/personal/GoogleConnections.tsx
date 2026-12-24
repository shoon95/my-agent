import type { McpServer } from "@rakazo/contracts";
import {
  mainBot,
  mcpAccountLabel,
  mcpServerTakesAccounts,
  remoteMcpServerEdit,
  remoteMcpServerUpdate,
} from "@rakazo/core";
import { useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, StyleSheet, Text, TextInput, View } from "react-native";
import { selectedSpaceId } from "../../lib/api/api";
import {
  mailReviewPrompt,
  singleAccountMailReviewPrompt,
} from "../../lib/integrations/mail-review.prompt";
import {
  isMyMailReview,
  mailReviewName as reviewName,
  useRunningMailReviews,
} from "../../lib/integrations/mail-reviews";
import { finishMcpSignIn, signInToMcpServer } from "../../lib/integrations/mcp-oauth";
import { personalGoogle } from "../../lib/integrations/personal-google";
import { useMobileTokens } from "../../lib/native/native";
import { accountRpcQuery, refreshRpcQueries, rpcQuery, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { PluginIcon } from "../integrations/plugin-icon";
import { NativeActionButton } from "../native/native-action-button";

const accountsOf = (servers: McpServer[] | undefined, url: string) =>
  (servers ?? []).filter((server) => server.endpoint === url && !server.organization);
const connectedIn = (accounts: McpServer[]) =>
  accounts.filter((server) => server.enabled && server.oauthStatus === "connected").length;

function MailReview({
  botId,
  spaceId,
  name,
  reviews,
  blocksMain,
}: {
  botId: string;
  spaceId?: string;
  name: string;
  reviews: { ready: boolean; failed: boolean };
  /** This bot still runs the check, so the person's main bot cannot start its own. */
  blocksMain: boolean;
}) {
  const c = useMobileTokens();
  const routines = useScreenQuery(rpcQuery("routines/list", { botId }, spaceId));
  // 연결한 계정은 공간마다 다르다. 이 화면이 아니라 확인하는 봇이 있는 공간의 것을 센다.
  const servers = useScreenQuery(rpcQuery("mcp/servers/list", undefined, spaceId)).data;
  const counts = personalGoogle
    .filter((preset) => preset.id !== "google-drive")
    .map((preset) => connectedIn(accountsOf(servers, preset.url)));
  const connected = counts.some((count) => count > 0);
  const saved = routines.data?.find(
    (item) =>
      isMyMailReview(item) &&
      (item.prompt === mailReviewPrompt || item.prompt === singleAccountMailReviewPrompt),
  );
  const old = saved && saved.prompt !== mailReviewPrompt;
  // The bot that runs the check may be in another Space.
  const target = spaceId ? ({ scope: "space", spaceId } as const) : undefined;
  const toggle = useSave({
    target,
    save: async (_: void, send) => {
      if (saved)
        return send("routines/update", {
          routineId: saved.id,
          active: !saved.active,
          ...(old && !saved.active ? { prompt: mailReviewPrompt } : {}),
        });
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
  // 계정이 하나일 때 켜 둔 작업은 계정이 늘면 모든 계정을 보는 문구로 바꾼다.
  const renew = useSave({
    target,
    save: (routineId: string, send) =>
      send("routines/update", { routineId, prompt: mailReviewPrompt }),
    onSaved: () => refreshRpcQueries("routines/list"),
  });
  const several = counts.some((count) => count > 1);
  const outdated = several && old && saved.active ? saved.id : undefined;
  const { run } = renew;
  const renewed = useRef("");
  useEffect(() => {
    if (!outdated || renewed.current === outdated) return;
    renewed.current = outdated;
    run(outdated);
  }, [outdated, run]);
  if (!saved && !connected) return null;
  const conflict = !saved && routines.data?.some(isMyMailReview);
  return (
    <View style={[styles.panel, { borderColor: c.border }]}>
      <Text style={[styles.name, { color: c.foreground }]}>{reviewName}</Text>
      <Text style={[styles.body, { color: c.mutedForeground }]}>
        매일 한국 시간 9시 · 13시 · 17시 · 21시에 연결한 모든 계정의 메일과 일정을 확인해요. 결과는{" "}
        {name}의 대화에 남고 모델 사용량이 들어요.
      </Text>
      {blocksMain ? (
        <Text style={[styles.body, { color: c.mutedForeground }]}>
          지금은 이 봇이 맡고 있어요. 다른 비서에게 맡기려면 먼저 꺼 주세요.
        </Text>
      ) : null}
      {conflict ? (
        <Text style={{ color: c.mutedForeground }}>
          같은 이름의 작업이 있어요. 봇의 자동 실행에서 확인해 주세요.
        </Text>
      ) : (
        <NativeActionButton
          label={saved?.active ? "자동 확인 끄기" : "하루 네 번 확인하기"}
          disabled={
            toggle.pending ||
            !routines.isSuccess ||
            routines.isFetching ||
            // 다른 공간을 읽지 못해도 켜 둔 것은 끌 수 있다.
            (!saved?.active && (!reviews.ready || !connected))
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
          자동 실행 상태를 확인할 수 없어요. 다시 열어 주세요.
        </Text>
      ) : null}
    </View>
  );
}
/** 계정을 더하며 이름을 받는다. 서버는 로그인한 주소를 알 수 없어 이 이름만이 계정을 구분한다. */
function AddAccount({
  first,
  names,
  busy,
  onAdd,
  onCancel,
}: {
  /** 먼저 연결한 계정에 아직 이름이 없어 함께 받는다. */
  first: boolean;
  names: string[];
  busy: boolean;
  onAdd: (name: string, firstName?: string) => void;
  onCancel: () => void;
}) {
  const c = useMobileTokens();
  const [typed, setTyped] = useState({ first: "", name: "" });
  const name = typed.name.trim();
  const firstName = first ? typed.first.trim() : undefined;
  const given = [name, firstName].flatMap((item) => item?.toLowerCase() || []);
  const used = names.map((item) => item.toLowerCase());
  const problem = given.some((item) => item.includes("@"))
    ? "메일 주소 말고 회사, 개인처럼 짧은 이름을 적어 주세요."
    : given.some((item) => used.includes(item)) || (given.length > 1 && given[0] === given[1])
      ? "이미 있는 이름이에요. 다른 이름을 적어 주세요."
      : "";
  const field = (key: "first" | "name", label: string, placeholder: string) => (
    <View style={{ gap: 6 }}>
      <Text style={{ color: c.foreground, fontSize: 14 }}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        placeholder={placeholder}
        placeholderTextColor={c.mutedForeground}
        autoCapitalize="none"
        maxLength={30}
        editable={!busy}
        value={typed[key]}
        onChangeText={(text) => setTyped((now) => ({ ...now, [key]: text }))}
        style={[styles.input, { color: c.foreground, borderColor: c.border }]}
      />
    </View>
  );
  return (
    <View style={{ gap: 12 }}>
      {first ? field("first", "지금 연결된 계정의 이름", "예: 개인") : null}
      {field("name", "더할 계정의 이름", "예: 회사")}
      <Text style={[styles.body, { color: problem ? c.destructive : c.mutedForeground }]}>
        {problem ||
          "비서의 답과 승인 카드에 이 이름이 나와요. 다음 화면에서 더할 계정을 골라 주세요."}
      </Text>
      <NativeActionButton
        label="로그인하고 추가"
        disabled={busy || !name || firstName === "" || Boolean(problem)}
        onPress={() => onAdd(name, firstName)}
      />
      <NativeActionButton prominence="secondary" label="취소" disabled={busy} onPress={onCancel} />
    </View>
  );
}

type Connect = {
  preset: (typeof personalGoogle)[number];
  server?: McpServer;
  /** `server`와 같은 서비스에 이 이름의 계정을 더한다. */
  add?: { name: string; firstName?: string };
};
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
  const spaceId = selectedSpaceId() ?? me?.spaceId;
  const [notice, setNotice] = useState("");
  const [adding, setAdding] = useState("");
  const attempt = useRef<AbortController | null>(null);
  useEffect(() => () => attempt.current?.abort(), []);
  const connect = useSave({
    sensitive: true,
    save: async ({ preset, server, add }: Connect, send) => {
      setNotice("");
      attempt.current?.abort();
      const ctl = new AbortController();
      attempt.current = ctl;
      let id = server?.id;
      let name = server?.name ?? preset.name;
      if (server && add) {
        name = `${preset.name} (${add.name})`;
        const config =
          add.firstName &&
          remoteMcpServerUpdate(server, {
            ...remoteMcpServerEdit(server),
            name: `${preset.name} (${add.firstName})`,
          });
        if (config) await send("mcp/servers/update", { id: server.id, config });
        const added = await send("mcp/servers/addAccount", {
          id: server.id,
          name: add.name,
          expectedEndpoint: preset.url,
        });
        id = added.id;
        setAdding("");
        // 이전 서버는 "Gmail (개인) (회사)"처럼 먼저 있던 계정의 이름을 물려준다.
        const renamed =
          added.name !== name &&
          remoteMcpServerUpdate(added, { ...remoteMcpServerEdit(added), name });
        if (renamed) await send("mcp/servers/update", { id: added.id, config: renamed });
      }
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
        return name + " 연결을 마쳤어요.";
      if (result === "cancelled") return "연결을 취소했어요.";
      return "Google 로그인을 다시 시도해 주세요.";
    },
    onSaved: (message) => {
      setNotice(message);
      void refreshRpcQueries("connections/list");
      return refreshRpcQueries("mcp/servers/list");
    },
    // 로그인에 실패해도 더한 계정과 바꾼 이름은 남아 있다.
    onFailed: () => refreshRpcQueries("mcp/servers/list"),
  });
  const rows = personalGoogle.map((preset) => {
    const accounts = accountsOf(list.data, preset.url).sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt),
    );
    return {
      preset,
      accounts,
      connected: connectedIn(accounts),
      parent: accounts.find((r) => r.enabled && mcpServerTakesAccounts(r, spaceId)),
    };
  });
  const busy = connect.pending || list.isFetching;
  const status = (server?: McpServer) => {
    const connected = server?.oauthStatus === "connected";
    return (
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
    );
  };
  const actions = (preset: Connect["preset"], server?: McpServer) => {
    const label = server?.oauthStatus === "reconnect" ? "로그인" : "연결";
    const settled =
      server &&
      (server.oauthStatus === "connected" || !server.enabled || server.manageable === false);
    return (
      <>
        {settled ? null : (
          <NativeActionButton
            fill={false}
            label={label}
            accessibilityLabel={`${server?.name ?? preset.name} ${label}`}
            disabled={busy}
            onPress={() => connect.run({ preset, server })}
          />
        )}
        {server ? (
          <NativeActionButton
            fill={false}
            prominence="secondary"
            label="관리"
            accessibilityLabel={`${server.name} 관리`}
            disabled={busy}
            onPress={() => router.push({ pathname: "/mcp-server", params: { id: server.id } })}
          />
        ) : null}
      </>
    );
  };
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
        rows.map(({ preset, accounts, connected, parent }) => {
          const names = accounts.flatMap((server) => mcpAccountLabel(server) ?? []);
          const listed = accounts.length > 1 || names.length > 0;
          return (
            <View key={preset.id} style={[styles.panel, { borderColor: c.border }]}>
              <View style={styles.row}>
                <PluginIcon name={preset.name} logo={preset.logo} site={preset.site} size={38} />
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={[styles.name, { color: c.foreground }]}>
                    {preset.name.replace("Calendar", "캘린더").replace("Drive", "드라이브")}
                  </Text>
                  {listed ? null : status(accounts[0])}
                </View>
                {listed ? null : actions(preset, accounts[0])}
              </View>
              {listed
                ? accounts.map((server) => (
                    <View key={server.id} style={styles.row}>
                      <View style={{ flex: 1, gap: 4 }}>
                        <Text numberOfLines={2} style={{ color: c.foreground, fontSize: 15 }}>
                          {mcpAccountLabel(server) ?? "이름 없는 계정"}
                        </Text>
                        {status(server)}
                      </View>
                      {actions(preset, server)}
                    </View>
                  ))
                : null}
              <Text style={[styles.body, { color: c.mutedForeground }]}>{preset.detail}</Text>
              {!parent || !connected ? null : adding === preset.id ? (
                <AddAccount
                  first={mcpAccountLabel(parent) === null}
                  names={names}
                  busy={busy}
                  onAdd={(name, firstName) =>
                    connect.run({ preset, server: parent, add: { name, firstName } })
                  }
                  onCancel={() => setAdding("")}
                />
              ) : (
                <NativeActionButton
                  prominence="secondary"
                  label="다른 계정 추가"
                  accessibilityLabel={`${preset.name} 다른 계정 추가`}
                  disabled={busy}
                  onPress={() => setAdding(preset.id)}
                />
              )}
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
            ? /name already exists/.test(connect.error.message)
              ? "그 이름으로는 계정을 더할 수 없어요. 다른 이름을 적어 주세요."
              : "연결하지 못했어요. 테스트에 등록한 Google 계정으로 다시 시도해 주세요."
            : notice}
        </Text>
      ) : null}
      <Text style={[styles.body, { color: c.mutedForeground }]}>
        연결한 자료는 요청을 처리하는 봇과 AI 모델이 사용할 수 있어요. 이름 바꾸기와 연결 해제는
        관리에서 해요. 한 계정을 해제해도 다른 계정은 그대로 남아요.
      </Text>
      {reviewers.map((bot) => (
        <MailReview
          key={bot.id}
          botId={bot.id}
          spaceId={bot.spaceId}
          name={bot.name}
          reviews={reviews}
          blocksMain={reviews.running.length > 0 && Boolean(mainId) && bot.id !== mainId}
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
  input: { minHeight: 48, borderWidth: 1, borderRadius: 12, padding: 12, fontSize: 16 },
});
