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
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PersonalTabs } from "../components/personal/PersonalTabs";
import { Goals } from "../components/personal/Goals";
import { MiniApps } from "../components/personal/MiniApps";
import { Connections, connectionTitle } from "../components/personal/Connections";
import { TalkBar } from "../components/personal/TalkBar";
import { TodayHome } from "../components/personal/TodayHome";
import type { Day, TodayDetail } from "../components/personal/today-data";
import { isTodayDetail, todayDetails, when } from "../components/personal/today-data";
import { Workspace } from "../components/personal/Workspace";
import { NativeActionButton } from "../components/native/native-action-button";
import { NativeSymbol } from "../components/native/native-symbol";
import { SettingsGroup, SettingsRow } from "../components/settings/settings-group";
import { useSideInsets } from "../lib/layout/side-insets";
import { useMobileTokens } from "../lib/native/native";
import { pinnedScreens } from "../lib/navigation/linked-screens";
import { useScreenHeader } from "../lib/navigation/screen-header";
import { currentSessionGeneration } from "../lib/api/session";
import { useRecordingAccount } from "../lib/meetings/recording-device";
import { requestPersonal, ActionError, onPersonalChange } from "../lib/meetings/personal-api";
import { accountQuery, queryClient } from "../lib/query/query";
import { useScreenQuery } from "../lib/query/screen-query";
import { refreshPeople } from "../components/personal/people-connections";
import { personalServer } from "../lib/settings/personal-server";
import { useAppForeground } from "../lib/platform/app-foreground";
import { refreshBirthdays } from "../lib/phone-data/birthdays";
import { bestEffort } from "@rakazo/logging/best-effort";

export default function TodayScreen() {
  const account = useRecordingAccount();
  const { section, service } = useLocalSearchParams<{ section?: string; service?: string }>();
  const { key } = useRoute();
  useEffect(() => () => void pinnedScreens.delete(key), [key]);
  const tab = section === "connections" || section === "miniapps" ? section : "today";
  const detail = isTodayDetail(section) ? section : undefined;
  useScreenHeader({
    title: detail
      ? todayDetails[detail]
      : {
          connections: connectionTitle(service),
          miniapps: "미니앱",
          today: "오늘",
        }[tab],
  });
  const color = useMobileTokens(),
    side = useSideInsets(),
    { bottom } = useSafeAreaInsets();
  if (account === null || !personalServer()) return null;
  return (
    <View
      key={account}
      // 이 안의 어느 글 칸을 눌러도 여기까지 올라온다.
      onFocus={() => pinnedScreens.add(key)}
      style={{ flex: 1, backgroundColor: color.background }}
    >
      <View style={[{ flex: 1 }, side, (detail || service) && { paddingBottom: bottom }]}>
        {tab === "miniapps" ? (
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentInsetAdjustmentBehavior="automatic"
            contentContainerStyle={s.content}
          >
            <MiniApps />
          </ScrollView>
        ) : tab === "connections" ? (
          <Connections service={service} />
        ) : (
          <Planner section={detail ?? "home"} />
        )}
        {tab === "today" && (!detail || detail === "goals") ? <TalkBar /> : null}
      </View>
      {detail || service ? null : <PersonalTabs current={tab === "miniapps" ? "today" : tab} />}
    </View>
  );
}

function Planner({ section }: { section: "home" | TodayDetail }) {
  const home = section === "home";
  const gen = currentSessionGeneration();
  const read = accountQuery("personal-today", () => requestPersonal<Day>(gen, "today"));
  const { data, isError, refetch } = useScreenQuery(read);
  const focus = useIsFocused(),
    active = useAppForeground();
  const c = useMobileTokens(),
    router = useRouter();
  const [busy, setBusy] = useState(false),
    locked = useRef(false);
  const [refreshing, showRefresh] = useState(false);
  const top = useRef<import("react").ComponentRef<typeof ScrollView>>(null);
  useEffect(() => top.current?.scrollTo({ y: 0, animated: false }), [section]);
  useEffect(() => {
    if (!focus || !active || busy) return;
    return onPersonalChange(gen, () => void refetch());
  }, [focus, active, busy, gen, refetch]);
  const birthdays = data?.birthdays?.id,
    today = data?.today;
  useEffect(() => {
    if (home && focus && active && birthdays && today)
      void bestEffort("refresh birthdays", refreshBirthdays(gen, birthdays, today));
  }, [home, focus, active, gen, birthdays, today]);
  const save = (action: object, done?: () => void) =>
    run(() => requestPersonal<Day>(gen, "today", action), done);
  const finishTask = (id: string) =>
    void run(async () => {
      await requestPersonal(gen, "action", { action: "done", id, done: true });
      return requestPersonal<Day>(gen, "today");
    });
  async function run(send: () => Promise<Day>, done?: () => void) {
    if (locked.current || gen !== currentSessionGeneration()) return;
    locked.current = true;
    setBusy(true);
    try {
      await queryClient.cancelQueries({ queryKey: read.queryKey });
      const answer = await send();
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
  if (!data)
    return isError ? (
      <View style={s.content}>
        <Text style={dim}>개인 비서가 연결된 계정으로 로그인했는지 확인해 주세요.</Text>
        <NativeActionButton label="다시 시도" onPress={() => void refetch()} />
      </View>
    ) : (
      <ActivityIndicator style={{ marginTop: 40 }} />
    );
  const day = Object.assign(
    { linkChief: false, newsTopic: "", items: [], attention: [], inputs: [], work: [] },
    data,
  );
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
      {section === "goals" ? (
        <Goals data={day} busy={busy} save={save} />
      ) : section === "home" ? (
        <TodayHome data={day} busy={busy} save={save} finishTask={finishTask} />
      ) : section === "meetings" ? (
        <SettingsGroup>
          {data.meetings.map((row) => (
            <SettingsRow
              key={row.id}
              title={row.title}
              detail={when(row.created)}
              chevron="right"
              onPress={() => router.push({ pathname: "/moa", params: { record: row.id } })}
            />
          ))}
        </SettingsGroup>
      ) : (
        <Workspace section={section} data={day} busy={busy} save={save} />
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
