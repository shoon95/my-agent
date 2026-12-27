import { typeScale } from "@rakazo/ui-tokens";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Text, View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";
import { NativeSymbol } from "../native/native-symbol";
import { SettingsGroup, SettingsRow } from "../settings/settings-group";
import { AssistantNotes } from "./AssistantNotes";
import { phone } from "./PeopleConnections";
import { TodayMatches } from "./PersonMatches";
import { PromiseList, promiseLine } from "./PromiseList";
import { paymentLine, RecurringPayments } from "./RecurringPayments";
import type { Day, Save, TodayDetail } from "./today-data";
import { monthDay, todayDetails } from "./today-data";

const shownTasks = 3;
type Props = { data: Day; busy: boolean; save: Save; finishTask: (id: string) => void };

const count = (found: number) => (found ? `${found}건` : undefined);
function dueText(due: string, today: string) {
  if (!due) return undefined;
  return due < today ? "기한 지남" : due === today ? "오늘까지" : `${monthDay(due)}까지`;
}

/** '오늘'의 첫 화면: 비서가 꺼낸 것, 할 일, 챙길 것, 더 보기. */
export function TodayHome({ data, busy, save, finishTask }: Props) {
  const c = useMobileTokens();
  const router = useRouter();
  const pending = data.tasks.filter((task) => !task.done);
  const working = data.work.filter(({ state }) => !["done", "cancelled"].includes(state));
  const ideas = data.items.filter(({ kind }) => kind === "idea").length;
  const record = (id: string) => router.push({ pathname: "/moa", params: { record: id } });
  const detail = (section: TodayDetail, value?: string) => (
    <SettingsRow
      key={section}
      title={todayDetails[section]}
      value={value}
      chevron="right"
      onPress={() => router.push({ pathname: "/today", params: { section } })}
    />
  );
  return (
    <>
      <View style={{ gap: 4 }}>
        <Text accessibilityRole="header" style={[typeScale.title, { color: c.foreground }]}>
          {monthDay(data.today)}
        </Text>
        {data.holidays.length ? (
          <Text style={[typeScale.caption, { color: c.mutedForeground }]}>
            {`다가오는 공휴일: ${data.holidays.map(({ date, name }) => `${monthDay(date)} ${name}`).join(", ")}`}
          </Text>
        ) : null}
      </View>
      <AssistantNotes data={data} busy={busy} save={save} />
      <SettingsGroup label="할 일">
        {pending.slice(0, shownTasks).map(({ id, title, due }) => (
          <SettingsRow
            key={id}
            title={title}
            value={dueText(due, data.today)}
            leading={
              <NativeSymbol
                android="ellipse-outline"
                ios="circle"
                size={22}
                color={c.mutedForeground}
              />
            }
            accessibilityRole="checkbox"
            accessibilityState={{ checked: false, disabled: busy }}
            accessibilityHint="누르면 끝낸 일로 표시해요."
            disabled={busy}
            onPress={() => finishTask(id)}
          />
        ))}
        <SettingsRow
          title={pending.length ? "할 일 모두 보기" : "할 일 적어 두기"}
          value={count(pending.length)}
          chevron="right"
          onPress={() => record("tasks")}
        />
      </SettingsGroup>
      <TodayMatches phone={phone} />
      <ToCheck data={data} busy={busy} save={save} />
      <SettingsGroup label="더 보기">
        {detail("goals", count(data.goals.filter(({ progress }) => progress < 100).length))}
        {detail("library", count(data.items.length - ideas))}
        {detail("ideas", count(ideas))}
        {detail("work", count(working.length + data.attention.length))}
        {detail("memory")}
        <SettingsRow
          title="미니앱"
          chevron="right"
          onPress={() => router.push({ pathname: "/today", params: { section: "miniapps" } })}
        />
        <SettingsRow title="결과물" chevron="right" onPress={() => router.push("/artifacts")} />
        {data.meetings.length ? detail("meetings") : null}
        <SettingsRow title="지난 개인 대화" chevron="right" onPress={() => record("home")} />
        <SettingsRow
          title="비서 알림"
          value={data.enabled ? undefined : "꺼짐"}
          chevron="right"
          onPress={() => router.push("/notifications")}
        />
      </SettingsGroup>
    </>
  );
}

type List = "promises" | "nudges" | "payments";
/** 값이 있는 것만 한 줄씩 보이고, 누르면 그 목록을 연다. */
function ToCheck({ data, busy, save }: Omit<Props, "finishTask">) {
  const [opened, open] = useState<List>();
  const { promises, nudges, payments } = data;
  const lines = [
    { list: "promises" as const, line: promiseLine("promises", promises) },
    { list: "nudges" as const, line: promiseLine("nudges", nudges) },
    { list: "payments" as const, line: paymentLine(payments) },
  ];
  const sheet = {
    busy,
    save: (action: object) => void save(action),
    onClose: () => open(undefined),
  };
  return (
    <>
      <SettingsGroup label="챙길 것">
        {lines.map(({ list, line }) =>
          line ? (
            <SettingsRow key={list} {...line} chevron="right" onPress={() => open(list)} />
          ) : null,
        )}
      </SettingsGroup>
      {promises ? (
        <PromiseList kind="promises" promises={promises} open={opened === "promises"} {...sheet} />
      ) : null}
      {nudges ? (
        <PromiseList kind="nudges" promises={nudges} open={opened === "nudges"} {...sheet} />
      ) : null}
      {payments && opened === "payments" ? (
        <RecurringPayments payments={payments} {...sheet} />
      ) : null}
    </>
  );
}
