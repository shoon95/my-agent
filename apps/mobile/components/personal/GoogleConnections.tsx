import type { McpServer } from "@rakazo/contracts";
import {
  mainBot,
  mcpAccountLabel,
  mcpServerTakesAccounts,
  remoteMcpServerEdit,
  remoteMcpServerUpdate,
} from "@rakazo/core";
import { typeScale } from "@rakazo/ui-tokens";
import { useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Text } from "react-native";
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
import { NativeActionButton } from "../native/native-action-button";
import { SettingsGroup, SettingsInputRow, SettingsRow } from "../settings/settings-group";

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
  const failed = toggle.error || routines.isError || reviews.failed;
  return (
    <>
      <SettingsGroup
        label={reviewName}
        footer={`매일 한국 시간 9시, 13시, 17시, 21시에 연결한 모든 계정의 메일과 일정을 확인해요. 결과는 ${name}의 대화에 남고 모델 사용량이 들어요.${blocksMain ? " 지금은 이 봇이 맡고 있어요. 다른 비서에게 맡기려면 먼저 꺼 주세요." : ""}`}
      >
        {conflict ? (
          <SettingsRow title="같은 이름의 작업이 있어요. 봇의 자동 실행에서 확인해 주세요." />
        ) : (
          <SettingsRow
            title={saved?.active ? "자동 확인 끄기" : "하루 네 번 확인하기"}
            tinted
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
                name +
                  " 대화를 볼 수 있는 사람에게 결과가 보여요. 개인용으로 쓰는 봇에만 켜 주세요.",
                [
                  { text: "취소", style: "cancel" },
                  { text: "켜기", onPress: () => toggle.run() },
                ],
              );
            }}
          />
        )}
      </SettingsGroup>
      {failed ? (
        <Text style={[typeScale.caption, { color: c.destructive }]}>
          자동 실행 상태를 확인할 수 없어요. 다시 열어 주세요.
        </Text>
      ) : null}
    </>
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
    <SettingsInputRow
      accessibilityLabel={label}
      placeholder={`${label} (${placeholder})`}
      autoCapitalize="none"
      maxLength={30}
      editable={!busy}
      value={typed[key]}
      onChangeText={(text) => setTyped((now) => ({ ...now, [key]: text }))}
    />
  );
  return (
    <>
      <SettingsGroup label="계정 추가">
        {first ? field("first", "지금 연결된 계정의 이름", "예: 개인") : null}
        {field("name", "더할 계정의 이름", "예: 회사")}
      </SettingsGroup>
      <Text style={[typeScale.caption, { color: problem ? c.destructive : c.mutedForeground }]}>
        {problem ||
          "비서의 답과 승인 카드에 이 이름이 나와요. 다음 화면에서 더할 계정을 골라 주세요."}
      </Text>
      <NativeActionButton
        label="로그인하고 추가"
        disabled={busy || !name || firstName === "" || Boolean(problem)}
        onPress={() => onAdd(name, firstName)}
      />
      <NativeActionButton prominence="secondary" label="취소" disabled={busy} onPress={onCancel} />
    </>
  );
}

type Connect = {
  preset: (typeof personalGoogle)[number];
  server?: McpServer;
  /** `server`와 같은 서비스에 이 이름의 계정을 더한다. */
  add?: { name: string; firstName?: string };
};
/** 구글 계정을 잇고 지금 상태를 읽는다. 연결 목록과 서비스 상세가 함께 쓴다. */
export function useGoogle() {
  const list = useScreenQuery(rpcQuery("mcp/servers/list"));
  const me = useScreenQuery(accountRpcQuery("me")).data;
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
  let problem = "";
  if (connect.error)
    problem = /name already exists/.test(connect.error.message)
      ? "그 이름으로는 계정을 더할 수 없어요. 다른 이름을 적어 주세요."
      : "연결하지 못했어요. 테스트에 등록한 Google 계정으로 다시 시도해 주세요.";
  return { list, rows, busy, connect, notice, problem, adding, setAdding };
}

const signedOut = (server?: McpServer) => server?.enabled && server.oauthStatus === "reconnect";
const stateOf = (server?: McpServer) => {
  if (server && !server.enabled) return "사용 중지";
  if (server?.oauthStatus === "connected") return "연결됨";
  return signedOut(server) ? "로그인 필요" : "연결 안 됨";
};

/** 구글 서비스 하나의 계정과 맡겨 둔 일. */
export function GoogleConnections({ service }: { service: string }) {
  const c = useMobileTokens();
  const router = useRouter();
  const { list, rows, busy, connect, notice, problem, adding, setAdding } = useGoogle();
  const me = useScreenQuery(accountRpcQuery("me")).data;
  const bots = useScreenQuery(rpcQuery("bots/list")).data;
  const only = !me?.mainBotId && bots?.length === 1 ? bots[0] : undefined;
  const main = me && bots && (mainBot(bots, me.mainBotId) ?? only);
  // The bots above are this Space's, and the one chosen may be in another.
  const mainId = me?.mainBotId ?? main?.id;
  const reviews = useRunningMailReviews();
  const reviewers = reviews.running.length ? reviews.running : main ? [main] : [];
  const row = rows.find((item) => item.preset.id === service);
  if (list.isPending) return <ActivityIndicator />;
  if (list.isError)
    return <NativeActionButton label="연결 상태 다시 확인" onPress={() => void list.refetch()} />;
  if (!row) return null;
  const { preset, accounts, connected, parent } = row;
  const names = accounts.flatMap((server) => mcpAccountLabel(server) ?? []);
  const listed = accounts.length > 1 || names.length > 0;
  const accountRows = accounts.flatMap((server) => {
    const name = mcpAccountLabel(server) ?? (listed ? "이름 없는 계정" : "내 계정");
    const label = signedOut(server) ? "로그인" : "연결";
    const manage = (
      <SettingsRow
        key={server.id}
        title={name}
        detail={stateOf(server)}
        chevron="right"
        disabled={busy}
        accessibilityLabel={`${server.name} 관리`}
        onPress={() => router.push({ pathname: "/mcp-server", params: { id: server.id } })}
      />
    );
    if (server.oauthStatus === "connected" || !server.enabled || server.manageable === false)
      return manage;
    return [
      manage,
      <SettingsRow
        key={`${server.id}-connect`}
        title={listed ? `${name} ${label}` : label}
        tinted
        accessibilityLabel={`${server.name} ${label}`}
        disabled={busy}
        onPress={() => connect.run({ preset, server })}
      />,
    ];
  });
  return (
    <>
      {accounts.length ? (
        <SettingsGroup label="계정">
          {accountRows}
          {parent && connected && adding !== preset.id ? (
            <SettingsRow
              key="add"
              title="다른 계정 추가"
              tinted
              accessibilityLabel={`${preset.name} 다른 계정 추가`}
              disabled={busy}
              onPress={() => setAdding(preset.id)}
            />
          ) : null}
        </SettingsGroup>
      ) : (
        <NativeActionButton
          label="연결"
          accessibilityLabel={`${preset.name} 연결`}
          disabled={busy}
          onPress={() => connect.run({ preset })}
        />
      )}
      {parent && connected && adding === preset.id ? (
        <AddAccount
          first={mcpAccountLabel(parent) === null}
          names={names}
          busy={busy}
          onAdd={(name, firstName) =>
            connect.run({ preset, server: parent, add: { name, firstName } })
          }
          onCancel={() => setAdding("")}
        />
      ) : null}
      {connect.pending ? <ActivityIndicator /> : null}
      {notice || problem ? (
        <Text
          accessibilityLiveRegion="polite"
          style={[typeScale.caption, { color: problem ? c.destructive : c.foreground }]}
        >
          {problem || notice}
        </Text>
      ) : null}
      {service === "google-drive"
        ? null
        : reviewers.map((bot) => (
            <MailReview
              key={bot.id}
              botId={bot.id}
              spaceId={bot.spaceId}
              name={bot.name}
              reviews={reviews}
              blocksMain={reviews.running.length > 0 && Boolean(mainId) && bot.id !== mainId}
            />
          ))}
      <Text style={[typeScale.caption, { color: c.mutedForeground }]}>
        연결한 자료는 요청을 처리하는 봇과 AI 모델이 사용할 수 있어요. 이름 바꾸기와 연결 해제는
        계정을 누르면 할 수 있어요. 한 계정을 해제해도 다른 계정은 그대로 남아요.
      </Text>
    </>
  );
}
