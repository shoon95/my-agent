import { useLocalSearchParams, useRoute, useRouter, useIsFocused } from "expo-router";
import { useEffect, useRef, useState } from "react";
import {
  Alert,
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  RefreshControl,
  Switch,
} from "react-native";
import { PersonalTabs } from "../components/personal/PersonalTabs";
import { MiniApps } from "../components/personal/MiniApps";
import { Birthdays } from "../components/personal/Birthdays";
import { DeviceSources } from "../components/personal/DeviceSources";
import { Workspace, type WorkspaceData } from "../components/personal/Workspace";
import { GoogleConnections } from "../components/personal/GoogleConnections";
import { NativeActionButton } from "../components/native/native-action-button";
import { NativeSymbol } from "../components/native/native-symbol";
import { useSideInsets } from "../lib/layout/side-insets";
import { useMobileTokens } from "../lib/native/native";
import { pinnedScreens } from "../lib/navigation/linked-screens";
import { useScreenHeader } from "../lib/navigation/screen-header";
import { currentSessionGeneration } from "../lib/api/session";
import { useRecordingAccount } from "../lib/meetings/recording-device";
import { requestPersonal, ActionError, onPersonalChange } from "../lib/meetings/personal-api";
import { accountQuery, queryClient } from "../lib/query/query";
import { useScreenQuery } from "../lib/query/screen-query";
import { ConnectionVault } from "../components/personal/ConnectionVault";
import { PeopleConnections, phone } from "../components/personal/PeopleConnections";
import { TodayMatches } from "../components/personal/PersonMatches";
import type { Promises } from "../components/personal/PromiseList";
import { PromiseList } from "../components/personal/PromiseList";
import type { Payments } from "../components/personal/RecurringPayments";
import { RecurringPayments } from "../components/personal/RecurringPayments";
import { refreshPeople } from "../components/personal/people-connections";
import { personalServer } from "../lib/settings/personal-server";
import { useAppForeground } from "../lib/platform/app-foreground";
import type { BirthdayDay } from "../lib/phone-data/birthdays";
import { refreshBirthdays } from "../lib/phone-data/birthdays";
import { bestEffort } from "@rakazo/logging/best-effort";

type Row = { id: string; title: string };
type Day = WorkspaceData & {
  today: string;
  nextCheck: number;
  enabled: boolean;
  interests: string;
  working: boolean;
  goals: (Row & { progress: number })[];
  tasks: (Row & { done: number; due: string })[];
  meetings: (Row & { created: number })[];
  holidays: { name: string; date: string }[];
  followups: (Row & { at: number; automatic: number })[];
  /** ask는 참가할지 물은 회의의 상태이고, link는 그 회의의 주소다. 옛 서버에는 없다. */
  feed: {
    id: string;
    text: string;
    at: number;
    kind: string;
    ask?: string | null;
    link?: string | null;
  }[];
  /** 옛 서버에는 없다. */
  promises?: Promises;
  nudges?: Promises;
  payments?: Payments;
  birthdays?: BirthdayDay["birthdays"];
};
const noteLabels: Record<string, string> = {
  reminder: "다시 확인",
  error: "확인 필요",
  connection: "연결 끊김",
  morning: "아침 브리핑",
  meeting: "회의 전 준비물",
  attend: "회의 참가",
};
const askStates: Record<string, string> = {
  asked:
    "참가를 누르면 음성, 화면, 채팅 기록과 OpenAI 분석에 참가자 동의를 받았다고 확인하는 거예요. 시작할 때까지 답이 없으면 들어가지 않아요.",
  approved: "시작 시각에 들어가요. Meet에서 입장을 허용해 주세요.",
  joining: "참가를 요청하고 있어요.",
  done: "참가를 요청했어요. Meet에서 입장을 허용해 주세요.",
};
const when = (ms: number) =>
  new Date(ms).toLocaleString("ko-KR", {
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Seoul",
  });
export default function TodayScreen() {
  const account = useRecordingAccount();
  const { section } = useLocalSearchParams<{ section?: string }>();
  const { key } = useRoute();
  useEffect(() => () => void pinnedScreens.delete(key), [key]);
  const tab =
    section === "connections" || section === "goals" || section === "miniapps" ? section : "today";
  useScreenHeader({
    title: { connections: "앱 연결", goals: "목표", miniapps: "미니앱", today: "오늘" }[tab],
  });
  const color = useMobileTokens(),
    side = useSideInsets();
  if (account === null || !personalServer()) return null;
  return (
    <View
      key={account}
      // 이 안의 어느 글 칸을 눌러도 여기까지 올라온다.
      onFocus={() => pinnedScreens.add(key)}
      style={{ flex: 1, backgroundColor: color.background }}
    >
      <View style={[{ flex: 1 }, side]}>
        {tab === "miniapps" ? (
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentInsetAdjustmentBehavior="automatic"
            contentContainerStyle={s.content}
          >
            <MiniApps />
          </ScrollView>
        ) : tab === "connections" ? (
          <ScrollView
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets
            contentInsetAdjustmentBehavior="automatic"
            contentContainerStyle={s.content}
          >
            <GoogleConnections />
            <PeopleConnections />
            <ConnectionVault />
            <DeviceSources />
            <Birthdays />
          </ScrollView>
        ) : (
          <Planner goals={tab === "goals"} />
        )}
      </View>
      <PersonalTabs current={tab === "miniapps" ? "today" : tab} />
    </View>
  );
}

function Planner({ goals }: { goals: boolean }) {
  const gen = currentSessionGeneration();
  const read = accountQuery("personal-today", () => requestPersonal<Day>(gen, "today"));
  const { data, isError, refetch } = useScreenQuery(read);
  const focus = useIsFocused(),
    active = useAppForeground();
  const c = useMobileTokens(),
    router = useRouter();
  const [busy, setBusy] = useState(false),
    locked = useRef(false);
  const [goal, setGoal] = useState(""),
    [topic, setTopic] = useState(""),
    [interest, setInterest] = useState<string | null>(null);
  const [refreshing, showRefresh] = useState(false);
  const [delay, setDelay] = useState(60);
  const top = useRef<import("react").ComponentRef<typeof ScrollView>>(null);
  useEffect(() => top.current?.scrollTo({ y: 0, animated: false }), [goals]);
  useEffect(() => {
    if (!focus || !active || busy) return;
    return onPersonalChange(gen, () => void refetch());
  }, [focus, active, busy, gen, refetch]);
  const birthdays = data?.birthdays?.id,
    today = data?.today;
  useEffect(() => {
    if (!goals && focus && active && birthdays && today)
      void bestEffort("refresh birthdays", refreshBirthdays(gen, birthdays, today));
  }, [goals, focus, active, gen, birthdays, today]);
  async function save(action: object, done?: () => void) {
    if (locked.current || gen !== currentSessionGeneration()) return;
    locked.current = true;
    setBusy(true);
    try {
      await queryClient.cancelQueries({ queryKey: read.queryKey });
      const answer = await requestPersonal<Day>(gen, "today", action);
      if (gen !== currentSessionGeneration()) return;
      queryClient.setQueryData(read.queryKey, answer);
      done?.();
    } catch (e) {
      if (gen === currentSessionGeneration())
        Alert.alert(
          e instanceof ActionError
            ? e.message
            : "저장 상태를 확인해 주세요. 아래로 당기면 새로고침돼요.",
        );
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  const fg = { color: c.foreground },
    dim = [s.hint, { color: c.mutedForeground }],
    panel = [s.panel, { borderColor: c.border }],
    field = [s.input, fg, { borderColor: c.border }];
  const open = (record: string) => router.push({ pathname: "/moa", params: { record } });
  if (!data)
    return isError ? (
      <View style={s.content}>
        <Text style={dim}>개인 비서가 연결된 계정으로 로그인했는지 확인해 주세요.</Text>
        <NativeActionButton label="다시 시도" onPress={() => void refetch()} />
      </View>
    ) : (
      <ActivityIndicator style={{ marginTop: 40 }} />
    );
  const pending = data.tasks.filter((t) => !t.done);
  const selected = interest ?? data.interests;
  return (
    <ScrollView
      ref={top}
      contentContainerStyle={s.content}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => {
            showRefresh(true);
            refreshPeople();
            void refetch().finally(() => showRefresh(false));
          }}
        />
      }
    >
      {isError ? (
        <Text style={dim}>마지막으로 확인한 내용이에요. 아래로 당겨 새로고침하세요.</Text>
      ) : null}
      {goals ? (
        <>
          <Text style={[s.title, fg]}>이루고 싶은 일</Text>
          <View style={panel}>
            <TextInput
              style={field}
              placeholder="예) 주 3회 30분씩 운동하기"
              placeholderTextColor={c.mutedForeground}
              maxLength={120}
              value={goal}
              editable={!busy}
              onChangeText={setGoal}
              accessibilityLabel="새 목표"
            />
            <NativeActionButton
              label="목표 추가"
              disabled={busy || !goal.trim()}
              onPress={() => void save({ action: "goal", text: goal }, () => setGoal(""))}
            />
          </View>
          {data.goals.map((row) => (
            <View key={row.id} style={panel}>
              <View style={s.row}>
                <Text style={[s.head, fg, { flex: 1 }]}>{row.title}</Text>
                <Text style={[s.head, { color: row.progress === 100 ? c.success : c.link }]}>
                  {row.progress}%
                </Text>
              </View>
              <View style={{ height: 7, backgroundColor: c.border, borderRadius: 4 }}>
                <View
                  style={{
                    backgroundColor: row.progress === 100 ? c.success : c.link,
                    height: 7,
                    borderRadius: 4,
                    width: (row.progress + "%") as `${number}%`,
                  }}
                />
              </View>
              <View style={s.row}>
                {[-10, 10, 100].map((n) => (
                  <NativeActionButton
                    key={n}
                    fill={false}
                    label={n === 100 ? "완료" : n === 10 ? "+10%" : "−10%"}
                    prominence="secondary"
                    disabled={busy || (n < 0 ? row.progress === 0 : row.progress === 100)}
                    onPress={() =>
                      void save({
                        action: "progress",
                        id: row.id,
                        value: Math.max(0, Math.min(100, n === 100 ? 100 : row.progress + n)),
                      })
                    }
                  />
                ))}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="목표 삭제"
                  hitSlop={10}
                  onPress={() =>
                    Alert.alert("목표를 지울까요?", row.title, [
                      { text: "취소", style: "cancel" },
                      {
                        text: "삭제",
                        style: "destructive",
                        onPress: () => void save({ action: "removeGoal", id: row.id }),
                      },
                    ])
                  }
                >
                  <NativeSymbol android="trash-outline" ios="trash" color={c.mutedForeground} />
                </Pressable>
              </View>
            </View>
          ))}
          <Text style={[s.title, fg]}>다시 확인할 일</Text>
          {data.followups.map((r) => (
            <View key={r.id} style={s.row}>
              <View style={{ flex: 1 }}>
                <Text style={[s.body, fg]}>{r.title}</Text>
                <Text style={dim}>
                  {when(r.at)}
                  {r.automatic ? " · 비서가 예약" : ""}
                </Text>
              </View>
              <NativeActionButton
                fill={false}
                prominence="plain"
                label="취소"
                disabled={busy}
                onPress={() => void save({ action: "cancelLater", id: r.id })}
              />
            </View>
          ))}
          <View style={panel}>
            <TextInput
              value={topic}
              onChangeText={setTopic}
              style={field}
              editable={!busy}
              placeholderTextColor={c.mutedForeground}
              maxLength={150}
              placeholder="예) 회의 자료 준비 상황 확인"
              accessibilityLabel="다시 확인할 주제"
            />
            <View style={s.row}>
              {[60, 180, 1440].map((n) => (
                <NativeActionButton
                  fill={false}
                  key={n}
                  label={n === 1440 ? "하루 뒤" : n / 60 + "시간 뒤"}
                  prominence={n === delay ? "primary" : "secondary"}
                  onPress={() => setDelay(n)}
                />
              ))}
            </View>
            <NativeActionButton
              label="다시 확인 예약"
              disabled={busy || !topic.trim() || data.followups.length >= 10}
              onPress={() =>
                void save({ action: "later", text: topic, at: Date.now() + delay * 60000 }, () =>
                  setTopic(""),
                )
              }
            />
            <Text style={dim}>
              등록한 주제는 오늘과 개인 대화에 표시돼요. 최대 10개까지 등록할 수 있어요.
            </Text>
          </View>
        </>
      ) : (
        <>
          <Text style={[s.title, fg]}>
            {Number(data.today.slice(5, 7))}월 {Number(data.today.slice(8))}일
          </Text>
          <View style={s.row}>
            {(
              [
                [
                  "할 일 " + pending.length,
                  "checkbox-outline",
                  "checkmark.circle",
                  () => open("tasks"),
                ],
                [
                  "미니앱",
                  "apps-outline",
                  "square.grid.2x2",
                  () => router.push({ pathname: "/today", params: { section: "miniapps" } }),
                ],
                ["결과물", "folder-open-outline", "folder", () => router.push("/artifacts")],
                ["개인 대화", "chatbubble-outline", "bubble.left", () => open("home")],
              ] as const
            ).map(([label, android, ios, fn]) => (
              <Pressable
                key={label}
                accessibilityRole="button"
                style={[panel, { flex: 1, alignItems: "center", paddingHorizontal: 3 }]}
                onPress={fn}
              >
                <NativeSymbol android={android} ios={ios} size={22} color={c.link} />
                <Text style={[s.hint, fg]}>{label}</Text>
              </Pressable>
            ))}
          </View>
          <TodayMatches phone={phone} />
          {(["promises", "nudges"] as const).map((kind) => {
            const promises = data[kind];
            return promises ? (
              <PromiseList
                key={kind}
                kind={kind}
                promises={promises}
                busy={busy}
                save={(action) => void save(action)}
              />
            ) : null;
          })}
          {data.payments ? (
            <RecurringPayments
              payments={data.payments}
              busy={busy}
              save={(action) => void save(action)}
            />
          ) : null}
          <Workspace
            data={Object.assign(
              { linkChief: false, newsTopic: "", items: [], attention: [], inputs: [], work: [] },
              data,
            )}
            busy={busy}
            save={save}
          >
            {pending.slice(0, 3).map((item) => (
              <Pressable key={item.id} style={s.row} onPress={() => open("tasks")}>
                <NativeSymbol android="ellipse-outline" ios="circle" color={c.mutedForeground} />
                <Text style={[s.body, fg, { flex: 1 }]}>{item.title}</Text>
                <Text style={dim}>{item.due}</Text>
              </Pressable>
            ))}
            <Text style={[s.title, fg]}>먼저 챙긴 일</Text>
            {data.working ? <Text style={dim}>남은 일과 회의 기록을 살펴보고 있어요.</Text> : null}
            {!data.feed.length && !data.working ? (
              <Text style={dim}>
                지금은 새 소식이 없어요. 목표를 정하거나 회의에서 할 일을 남겨 보세요.
              </Text>
            ) : null}
            {data.feed.map((note) => (
              <View key={note.id} style={panel}>
                <View style={s.row}>
                  <Text style={dim}>
                    {noteLabels[note.kind] ?? "비서의 제안"} · {when(note.at)}
                  </Text>
                  {note.ask === "asked" || note.ask === "approved" ? null : (
                    <NativeActionButton
                      fill={false}
                      prominence="plain"
                      label="숨기기"
                      disabled={busy}
                      onPress={() => void save({ action: "hide", id: note.id })}
                    />
                  )}
                </View>
                <Text selectable style={[fg, s.body]}>
                  {note.text}
                </Text>
                {note.ask && note.link ? (
                  <Text style={dim}>{note.link.replace("https://", "")}</Text>
                ) : null}
                {note.ask && askStates[note.ask] ? (
                  <Text style={dim}>{askStates[note.ask]}</Text>
                ) : null}
                {note.ask === "asked" ? (
                  <NativeActionButton
                    label="참가"
                    disabled={busy}
                    onPress={() => void save({ action: "attend", id: note.id, to: "join" })}
                  />
                ) : null}
                {note.ask === "asked" || note.ask === "approved" ? (
                  <NativeActionButton
                    prominence="plain"
                    label={note.ask === "asked" ? "건너뛰기" : "참가 취소"}
                    disabled={busy}
                    onPress={() => void save({ action: "attend", id: note.id, to: "skip" })}
                  />
                ) : null}
                {note.kind === "connection" ? (
                  <NativeActionButton
                    label="다시 연결"
                    onPress={() =>
                      router.push({ pathname: "/today", params: { section: "connections" } })
                    }
                  />
                ) : null}
              </View>
            ))}
          </Workspace>
          {data.meetings.length ? <Text style={[s.title, fg]}>최근 회의</Text> : null}
          {data.meetings.slice(0, 3).map((r) => (
            <Pressable key={r.id} style={s.row} onPress={() => open(r.id)}>
              <NativeSymbol android="videocam-outline" ios="video" />
              <View style={{ flex: 1 }}>
                <Text style={[s.body, fg]}>{r.title}</Text>
                <Text style={dim}>{when(r.created)}</Text>
              </View>
              <NativeSymbol android="chevron-forward" ios="chevron.right" />
            </Pressable>
          ))}
          {data.holidays.length ? (
            <Text style={dim}>
              다가오는 공휴일 ·{" "}
              {data.holidays.map((h) => h.date.slice(5) + " " + h.name).join(" / ")}
            </Text>
          ) : null}
          <View style={panel}>
            <View style={s.row}>
              <Text style={[s.head, fg]}>자동 제안</Text>
              <Switch
                accessibilityLabel="자동 제안"
                disabled={busy}
                value={data.enabled}
                onValueChange={(enabled) =>
                  void save({ action: "preferences", enabled, text: data.interests })
                }
              />
            </View>
            <Text style={dim}>
              {data.enabled ? "다음 확인 · " + when(data.nextCheck) + " (한국 시간)\n" : ""}매일 네
              번과 변경 시 관심사·목표·할 일·최근 회의록·개인 대화를 서버에서 Codex로 검토해요.
              필요한 주제는 한 번 더 확인해요. 이동 시간을 어림하려고 이어진 두 일정의 장소 이름을
              AI 모델 회사로 보내요. 끄면 자동 예약도 취소돼요.
            </Text>
            <TextInput
              style={field}
              multiline
              maxLength={500}
              editable={!busy}
              accessibilityLabel="관심사와 제안 방식"
              placeholder="예) 스터디 전에는 연습 문제를 준비해 줘"
              placeholderTextColor={c.mutedForeground}
              value={selected}
              onChangeText={setInterest}
            />
            <NativeActionButton
              label="관심사 저장"
              disabled={busy || selected === data.interests}
              onPress={() =>
                void save({ action: "preferences", enabled: data.enabled, text: selected }, () =>
                  setInterest(null),
                )
              }
            />
          </View>
        </>
      )}
    </ScrollView>
  );
}
const s = StyleSheet.create({
  content: { paddingHorizontal: 18, paddingTop: 16, paddingBottom: 42, gap: 16 },
  title: { fontSize: 21, fontWeight: "700", marginTop: 6 },
  head: { fontSize: 17, fontWeight: "600" },
  body: { fontSize: 16, lineHeight: 24 },
  hint: { fontSize: 14, lineHeight: 21 },
  row: {
    flexDirection: "row",
    gap: 8,
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
  },
  panel: { borderRadius: 20, padding: 16, gap: 12, borderWidth: StyleSheet.hairlineWidth },
  input: {
    fontSize: 16,
    paddingHorizontal: 12,
    paddingVertical: 12,
    minHeight: 46,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
});
