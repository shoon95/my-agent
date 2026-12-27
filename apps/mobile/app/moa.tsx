import { t } from "@lingui/core/macro";
import { useIsFocused, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { PersonalTabs } from "../components/personal/PersonalTabs";
import { personalServer } from "../lib/settings/personal-server";
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Text, View } from "react-native";
import { NativeActionButton } from "../components/native/native-action-button";
import {
  SettingsGroup,
  SettingsInputRow,
  SettingsRow,
  SettingsSwitch,
} from "../components/settings/settings-group";
import { requestPersonal, ActionError, onPersonalChange } from "../lib/meetings/personal-api";
import { currentSessionGeneration } from "../lib/api/session";
import { useSideInsets } from "../lib/layout/side-insets";
import { useRecordingAccount } from "../lib/meetings/recording-device";
import { native, useThemedStyles } from "../lib/native/native";
import { useScreenHeader } from "../lib/navigation/screen-header";
import { useAppForeground } from "../lib/platform/app-foreground";
import { openExternalUrl } from "../lib/platform/open-url";

type Room = {
  id: string;
  title: string;
  status: string;
  created: number;
  error?: string;
  capturing: boolean;
  captions?: "active" | "waiting" | "error";
  paired: number;
  publicReplies: number;
  publicOffers: number;
  hostMode: number;
  retryable: boolean;
  hasOffer: number;
};
type Task = { id: string; title: string; due: string; done?: number };
type Notes = {
  server: boolean;
  mac: boolean;
  pendingRooms: string[];
  pending: { id: string; sender: string; text: string; linkable: number }[];
  jobs: { kind: string; progress?: string }[];
  tasks: Task[];
  suggestions: Task[];
  rooms: Room[];
  selected: string;
  ready: boolean;
  messages: { id: number; role: string; text: string }[];
};
type Action =
  | {
      action: "join";
      url: string;
      approved: true;
      proactive: boolean;
      publicOffers: boolean;
      hostMode: boolean;
      publicReplies: boolean;
    }
  | { action: "leave" | "retry" | "unpair" | "stopCaptions"; room: string }
  | { action: "offer"; room: string; id: number; accept: boolean }
  | { action: "decide"; choice: "ignore" | "pair" | "approve"; id: string; room: string }
  | { action: "replies" | "publicOffers"; enabled: boolean; room: string }
  | { action: "chat"; text: string; room: string }
  | { action: "task"; text: string; date: string; room: string; suggestion?: string }
  | { action: "dismiss"; room: string; id: string }
  | { action: "done"; id: string; done: boolean };
const status: Record<string, string> = {
  joining: "입장 요청 중",
  waiting: "입장 허용 대기",
  joined: "회의 참가 중",
  leaving: "녹화 정리 중",
  processing: "녹화 처리 중",
  ready: "회의록 완성",
  failed: "확인 필요",
  ended: "회의 종료",
};
const roles: Record<string, string> = {
  user: "내 요청",
  research: "조사 결과",
  approved: "조사 요청",
  error: "확인 필요",
  notes: "회의록",
  draft: "개인 초안",
  meet_reply: "회의 채팅 답장",
  meet_uncertain: "전송 확인 필요",
};
const canLeave = (room: Room) => ["joining", "waiting", "joined"].includes(room.status);

function requestMeeting<T>(generation: number, room: string, action?: Action) {
  const path = action ? "action" : "state?view=assistant&room=" + encodeURIComponent(room);
  return requestPersonal<T>(generation, path, action);
}

export default function MeetingAssistant() {
  const account = useRecordingAccount();
  const { record } = useLocalSearchParams<{ record?: string }>();
  if (account === null || process.env.EXPO_PUBLIC_MOA !== "1") return null;
  return <AccountMeetings room={record ?? ""} key={String(account) + "/" + (record ?? "")} />;
}

function AccountMeetings({ room }: { room: string }) {
  const router = useRouter();
  const open = (record: string) => router.push({ pathname: "/moa", params: { record } });
  const [proactive, setProactive] = useState(true);
  const [publicOffers, setPublicOffers] = useState(true);
  const [question, ask] = useState("");
  const [edit, setEdit] = useState<Task>();
  const home = room === "home",
    tasks = room === "tasks";
  useScreenHeader({
    title: home ? t`개인 대화` : tasks ? t`할 일` : room ? t`회의 상세` : t`회의`,
  });
  const styles = useThemedStyles(createStyles);
  const side = useSideInsets();
  const foreground = useAppForeground();
  const focused = useIsFocused();
  const [url, setUrl] = useState("");
  const [approved, setApproval] = useState(false);
  const [hostMode, setHost] = useState(false);
  const [publicReplies, setReplies] = useState(false);
  const [data, setData] = useState<Notes>();
  const [revision, reload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const locked = useRef(false);
  const generation = currentSessionGeneration();
  const selected = data?.rooms.find((r) => r.id === room);
  const live = data?.rooms.find((r) => canLeave(r) || r.status === "leaving");
  useEffect(() => {
    if (!focused || !foreground || busy) return;
    let current = true;
    let loading = false;
    let changed = false;
    async function load() {
      if (!current) return;
      if (loading) {
        changed = true;
        return;
      }
      loading = true;
      try {
        const state = await requestMeeting<Notes>(generation, room);
        if (!current || currentSessionGeneration() !== generation) return;
        if (!state.pendingRooms) throw Error("version");
        setData(state);
        setError("");
      } catch (e) {
        if (!current) return;
        setData(undefined);
        setError(
          e instanceof Error && e.message === "login"
            ? "이 계정에 회의 비서가 연결되어 있지 않아요."
            : "회의 기록을 불러오지 못했어요. 새로고침해 주세요.",
        );
      } finally {
        loading = false;
        if (changed) {
          changed = false;
          void load();
        }
      }
    }
    void load();
    const stop = onPersonalChange(generation, load);
    return () => {
      current = false;
      stop();
    };
  }, [room, revision, busy, foreground, focused, generation]);

  async function run(action: Action) {
    if (locked.current || generation !== currentSessionGeneration()) return;
    locked.current = true;
    setBusy(true);
    try {
      const result = await requestMeeting<{ room: string }>(generation, room, action);
      if (generation !== currentSessionGeneration()) return;
      if (action.action === "join") {
        setUrl("");
        setApproval(false);
        setHost(false);
        setReplies(false);
        open(result.room);
      }
      if (action.action === "chat" && action.text === question.trim()) ask("");
      if (action.action === "task") {
        setEdit(undefined);
        if (!tasks) Alert.alert(t`할 일에 추가했어요`);
      }
    } catch (e) {
      if (generation === currentSessionGeneration())
        Alert.alert(
          t`요청을 확인하지 못했어요`,
          e instanceof ActionError ? e.message : t`목록을 새로고침한 후 처리 상태를 확인해 주세요.`,
        );
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  const detail = (r: Room) =>
    [
      r.hasOffer ? t`조사 제안` : "",
      data?.pendingRooms.includes(r.id) ? t`승인 대기` : "",
      r.capturing ? t`녹화 중` : status[r.status],
      new Date(r.created).toLocaleString("ko-KR"),
    ]
      .filter(Boolean)
      .join(" · ");
  const current = data && data.selected === room;
  const answering = data?.jobs.some((j) => j.kind === "chat");
  const review = (m: { id: number; text: string }) =>
    Alert.alert(
      t`공개 웹에서 조사할까요?`,
      m.text +
        "\n\n" +
        t`위 주제만 공개 웹에서 검색해요. 근거를 얻지 못하면 Google 뉴스에서 관련 기사를 찾아요. 여기서 승인한 결과는 나만 볼 수 있어요.`,
      [
        { text: t`취소`, style: "cancel" },
        {
          text: t`조사 시작`,
          onPress: () => void run({ action: "offer", room, id: m.id, accept: true }),
        },
      ],
    );
  const content = (
    <ScrollView
      style={[styles.screen, side]}
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
    >
      {error ? (
        <Text accessibilityRole="alert" style={styles.note}>
          {error}
        </Text>
      ) : !data ? (
        <ActivityIndicator />
      ) : null}
      {data && !data.server && (
        <Text style={styles.note}>
          {data.mac
            ? t`Mac에서 분석 중이에요. 자막 제안에는 서버 연결이 필요해요.`
            : t`회의를 정리하는 서버에 아직 연결되지 않았어요.`}
        </Text>
      )}
      {!room && data && (
        <>
          {live ? (
            <SettingsGroup label={t`진행 중`}>
              <SettingsRow
                title={live.title}
                detail={detail(live)}
                chevron="right"
                onPress={() => open(live.id)}
              />
            </SettingsGroup>
          ) : data.ready ? (
            <>
              <SettingsGroup
                label="Google Meet"
                footer="주최자 자동 처리와 전체 채팅 답장은 이 회의에만 적용돼요."
              >
                <SettingsInputRow
                  accessibilityLabel="회의 링크"
                  placeholder="https://meet.google.com/…"
                  keyboardType="url"
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={url}
                  editable={!busy}
                  onChangeText={(v) => {
                    setUrl(v);
                    setApproval(false);
                    setReplies(false);
                    setHost(false);
                  }}
                />
                <SettingsSwitch
                  label="참가자 동의를 받았어요"
                  detail="음성, 화면과 채팅을 기록하고 OpenAI로 보내 분석해요."
                  value={approved}
                  disabled={busy}
                  onChange={setApproval}
                />
                <SettingsSwitch
                  label={t`조사할 내용 먼저 제안`}
                  detail={t`한국어 자막을 OpenAI로 보내 확인할 주제를 찾아요.`}
                  value={proactive}
                  disabled={busy}
                  onChange={setProactive}
                />
                {proactive && (
                  <SettingsSwitch
                    label={t`Meet 전체 채팅에 먼저 제안`}
                    detail={t`제안 직후 내 채팅 답변을 OpenAI가 해석해요. “응, 찾아봐”라고 하면 웹에서 확인하고 짧게 공유해요.`}
                    value={publicOffers}
                    disabled={busy}
                    onChange={setPublicOffers}
                  />
                )}
                <SettingsSwitch
                  label="내가 주최하는 회의"
                  detail={
                    publicOffers && proactive
                      ? t`주최자로 확인되면 제안에 바로 답할 수 있고, 내 @비서 요청을 최대 8건 자동 처리해요.`
                      : t`주최자가 보낸 @비서 요청을 최대 8건 자동 처리해요.`
                  }
                  value={hostMode}
                  disabled={busy}
                  onChange={(v) => {
                    setHost(v);
                    setReplies(false);
                  }}
                />
                {hostMode ? (
                  <SettingsSwitch
                    label={t`일반 요청에도 전체 채팅 답장`}
                    value={publicReplies}
                    disabled={busy}
                    onChange={setReplies}
                  />
                ) : null}
              </SettingsGroup>
              <NativeActionButton
                label="비서 참가시키기"
                busy={busy}
                disabled={busy || !approved || !url.trim()}
                onPress={() =>
                  void run({
                    action: "join",
                    url: url.trim(),
                    approved: true,
                    proactive,
                    publicOffers: proactive && publicOffers,
                    hostMode,
                    publicReplies,
                  })
                }
              />
            </>
          ) : (
            <Text style={styles.note}>{t`회의 참가 서비스가 준비 중이에요.`}</Text>
          )}
          <SettingsGroup>
            <SettingsRow title={t`개인 대화`} chevron="right" onPress={() => open("home")} />
            <SettingsRow title={t`할 일`} chevron="right" onPress={() => open("tasks")} />
          </SettingsGroup>
          <SettingsGroup label={t`회의 기록`}>
            {data.rooms
              .filter((r) => r.id !== live?.id)
              .map((r) => (
                <SettingsRow
                  key={r.id}
                  title={r.title}
                  detail={detail(r)}
                  chevron="right"
                  onPress={() => open(r.id)}
                />
              ))}
          </SettingsGroup>
        </>
      )}

      {room && !tasks && data && !current && (
        <Text
          style={styles.note}
        >{t`회의 기록이 없어요. 목록으로 돌아가서 다시 선택해 주세요.`}</Text>
      )}
      {selected && current && (
        <SettingsGroup label={detail(selected)} footer={selected.error || undefined}>
          <SettingsRow title={selected.title} />
          {canLeave(selected) && selected.status === "joined" && (
            <>
              {selected.captions && (
                <SettingsRow
                  title={
                    selected.captions === "active"
                      ? t`한국어 자막 확인 중`
                      : selected.captions === "waiting"
                        ? t`한국어 자막 대기 중`
                        : t`자막 연결 재시도 중`
                  }
                  value={t`제안 중지`}
                  disabled={busy}
                  onPress={() =>
                    Alert.alert(
                      t`이 회의에서 제안을 중지할까요?`,
                      t`추가 자막 분석을 멈춰요. 녹화와 채팅은 계속돼요.`,
                      [
                        { text: t`취소`, style: "cancel" },
                        {
                          text: t`중지`,
                          onPress: () => void run({ action: "stopCaptions", room }),
                        },
                      ],
                    )
                  }
                />
              )}
              {selected.captions && (
                <SettingsSwitch
                  label={t`Meet 전체 채팅에 먼저 제안`}
                  detail={
                    selected.paired || selected.hostMode
                      ? t`3분 안에 “응, 찾아봐” 또는 “이번엔 됐어”처럼 채팅으로 답하세요.`
                      : t`내가 보낸 첫 @비서 요청을 아래에서 연결하면 채팅으로 조사를 승인할 수 있어요.`
                  }
                  value={!!selected.publicOffers}
                  disabled={busy}
                  onChange={(enabled) => void run({ action: "publicOffers", room, enabled })}
                />
              )}
              <SettingsSwitch
                label={t`일반 요청에 전체 채팅 답장`}
                detail={t`연결된 내 일반 채팅 요청에 짧게 답해요.`}
                value={!!selected.publicReplies}
                disabled={busy}
                onChange={(enabled) => void run({ action: "replies", room, enabled })}
              />
              {Boolean(selected.hostMode || selected.paired) && (
                <SettingsRow
                  title={t`채팅 요청 자동 처리 해제`}
                  disabled={busy}
                  onPress={() => void run({ action: "unpair", room })}
                />
              )}
            </>
          )}
          {canLeave(selected) && (
            <SettingsRow
              destructive
              title={t`퇴장하고 녹화 마무리`}
              disabled={busy}
              onPress={() =>
                Alert.alert(t`비서가 회의에서 나갈까요?`, selected.title, [
                  { text: t`취소`, style: "cancel" },
                  {
                    text: t`퇴장`,
                    style: "destructive",
                    onPress: () => void run({ action: "leave", room }),
                  },
                ])
              }
            />
          )}
          {selected.retryable && (
            <SettingsRow
              title={t`녹화 처리 다시 시도`}
              disabled={busy}
              onPress={() => void run({ action: "retry", room })}
            />
          )}
        </SettingsGroup>
      )}
      {current &&
        data?.pending.map((p) => (
          <SettingsGroup key={p.id} label={t`Meet 채팅 요청`}>
            <SettingsRow title={p.sender} detail={p.text} />
            <SettingsRow
              disabled={busy}
              title={t`비공개 초안 만들기`}
              onPress={() => void run({ action: "decide", choice: "approve", room, id: p.id })}
            />
            {Boolean(p.linkable) && selected?.status === "joined" && (
              <SettingsRow
                disabled={busy}
                title={t`내 요청으로 연결`}
                onPress={() =>
                  Alert.alert(
                    t`내가 보낸 요청인가요?`,
                    p.text +
                      "\n\n" +
                      t`이 회의에서 같은 발신자의 후속 요청을 최대 8건 처리해요. 전체 답장을 켜면 이번 요청부터 공유될 수 있어요.`,
                    [
                      { text: t`취소`, style: "cancel" },
                      {
                        text: t`연결`,
                        onPress: () =>
                          void run({ action: "decide", choice: "pair", room, id: p.id }),
                      },
                    ],
                  )
                }
              />
            )}
            <SettingsRow
              disabled={busy}
              title={t`건너뛰기`}
              onPress={() => void run({ action: "decide", choice: "ignore", room, id: p.id })}
            />
          </SettingsGroup>
        ))}
      {current &&
        data?.messages
          .filter((m) => m.role === "offer")
          .map((m) => (
            <SettingsGroup key={m.id} label={t`조사 제안`}>
              <SettingsRow title={m.text} detail={t`이 주제를 찾아볼까요?`} />
              <SettingsRow title={t`비공개로 조사`} disabled={busy} onPress={() => review(m)} />
              <SettingsRow
                title={t`건너뛰기`}
                disabled={busy}
                onPress={() => void run({ action: "offer", id: m.id, room, accept: false })}
              />
            </SettingsGroup>
          ))}
      {current &&
        data?.jobs
          .filter((j) => j.kind !== "listen" && j.kind !== "intent")
          .map((j, i) => (
            <Text key={i} style={styles.note}>
              {j.progress ||
                (
                  {
                    chat: "답변 준비 중",
                    draft: "초안 작성 중",
                    research: "공개 자료 조사 중",
                    media: "회의록 작성 중",
                  } as Record<string, string>
                )[j.kind] ||
                "처리 중"}
            </Text>
          ))}
      {current && (home || selected?.status === "ready") && (
        <SettingsGroup>
          <SettingsInputRow
            accessibilityLabel={t`질문`}
            multiline
            maxLength={4000}
            editable={!busy}
            placeholder={home ? t`비서에게 물어보세요` : t`이 회의에 대해 물어보세요`}
            value={question}
            onChangeText={ask}
          />
          {question.trim() ? (
            <SettingsRow
              tinted
              disabled={busy || answering}
              title={t`질문 보내기`}
              onPress={() => void run({ action: "chat", text: question.trim(), room })}
            />
          ) : !home ? (
            <SettingsRow
              tinted
              disabled={busy || answering}
              title={t`할 일 추출`}
              onPress={() =>
                void run({
                  action: "chat",
                  room,
                  text: "이 회의에서 정해진 할 일을 담당자와 기한을 포함해 추출해 줘.",
                })
              }
            />
          ) : null}
        </SettingsGroup>
      )}
      {(current || tasks) && edit && (
        <SettingsGroup label={t`할 일 추가`}>
          <SettingsInputRow
            accessibilityLabel={t`할 일`}
            placeholder={t`할 일`}
            value={edit.title}
            maxLength={180}
            onChangeText={(title) => setEdit({ ...edit, title })}
          />
          <SettingsInputRow
            accessibilityLabel={t`기한`}
            placeholder={t`기한 선택 사항 (YYYY-MM-DD)`}
            maxLength={10}
            value={edit.due}
            onChangeText={(due) => setEdit({ ...edit, due })}
          />
          <SettingsRow
            title={t`저장`}
            disabled={busy || !edit.title.trim()}
            onPress={() =>
              void run({
                action: "task",
                room: tasks ? "home" : room,
                text: edit.title,
                date: edit.due,
                suggestion: edit.id || undefined,
              })
            }
          />
          <SettingsRow title={t`취소`} onPress={() => setEdit(undefined)} />
        </SettingsGroup>
      )}
      {tasks && data && (
        <>
          {!edit && (
            <SettingsGroup>
              <SettingsRow
                title={t`할 일 추가`}
                onPress={() => setEdit({ id: "", title: "", due: "" })}
              />
            </SettingsGroup>
          )}
          <SettingsGroup
            label={t`할 일`}
            footer={t`기한이 지난 항목과 오늘 할 일은 개인 대화에서 확인할 수 있어요.`}
          >
            {data.tasks.map((task) => (
              <SettingsSwitch
                key={task.id}
                label={task.title}
                detail={task.done ? t`완료` : task.due || t`기한 미정`}
                value={!!task.done}
                disabled={busy}
                onChange={(done) => void run({ action: "done", id: task.id, done })}
              />
            ))}
          </SettingsGroup>
          {!data.tasks.length && <Text style={styles.note}>{t`등록한 할 일이 없어요.`}</Text>}
        </>
      )}
      {current &&
        !edit &&
        data?.suggestions.map((s) => (
          <SettingsGroup label={t`할 일 후보`} key={s.id}>
            <SettingsRow title={s.title} detail={s.due || t`기한 미정`} />
            <SettingsRow title={t`확인 후 추가`} onPress={() => setEdit(s)} />
            <SettingsRow
              title={t`제외`}
              disabled={busy}
              onPress={() => void run({ action: "dismiss", room, id: s.id })}
            />
          </SettingsGroup>
        ))}
      {current &&
        data?.messages
          .filter((m) => !["offer", "skipped"].includes(m.role))
          .reverse()
          .map((m) => (
            <Text key={m.id} selectable style={styles.message}>
              <Text style={styles.title}>
                {roles[m.role] ?? "회의 비서"}
                {"\n"}
              </Text>
              {m.role === "research"
                ? m.text.split(/(https:\/\/[^\s<>)]+)/g).map((part, index) =>
                    part.startsWith("https://") ? (
                      <Text
                        key={index}
                        accessibilityRole="link"
                        style={styles.link}
                        onPress={() =>
                          Alert.alert(t`브라우저에서 열까요?`, part, [
                            { text: t`취소`, style: "cancel" },
                            { text: t`열기`, onPress: () => void openExternalUrl(part) },
                          ])
                        }
                      >{t`원문 보기`}</Text>
                    ) : (
                      part
                    ),
                  )
                : m.text.replace(/^## /gm, "")}
            </Text>
          ))}
      {error && (
        <SettingsGroup>
          <SettingsRow
            tinted
            title={t`다시 연결`}
            disabled={busy}
            onPress={() => reload((x) => x + 1)}
          />
        </SettingsGroup>
      )}
    </ScrollView>
  );
  if (room || !personalServer()) return content;
  return (
    <View style={{ flex: 1 }}>
      {content}
      <PersonalTabs current="meetings" />
    </View>
  );
}

function createStyles() {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: native.groupedPage },
    content: { padding: 16, gap: 16 },
    note: { color: native.secondaryLabel },
    message: { color: native.label, fontSize: 16, lineHeight: 25 },
    link: { textDecorationLine: "underline" },
    title: { fontWeight: "600" },
  });
}
