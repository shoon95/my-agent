import { mobileRadius, typeScale } from "@rakazo/ui-tokens";
import { useState } from "react";
import { Alert, StyleSheet, Text, View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";
import { NativeActionButton } from "../native/native-action-button";
import { SettingsGroup, SettingsInputRow, SettingsRow } from "../settings/settings-group";
import { useAssistantChat } from "./assistant-chat";
import type { Day, Save } from "./today-data";
import { when } from "./today-data";

type Goal = Day["goals"][number];
type Props = {
  data: Pick<Day, "goals" | "followups" | "linkChief">;
  busy: boolean;
  save: Save;
};

/** 이루고 싶은 일과, 비서가 나중에 다시 볼 일. 더하고 고치는 것은 대화로도 된다. */
export function Goals({ data, busy, save }: Props) {
  const [text, edit] = useState("");
  const [opened, open] = useState("");
  // 비서가 내 자료를 볼 수 있을 때만 말로 예약할 수 있다.
  const mine = useAssistantChat(true);
  const { goals, followups, linkChief } = data;
  const chat = linkChief ? mine : undefined;
  return (
    <>
      <SettingsGroup label="이루고 싶은 일">
        {goals.map((goal) => (
          <GoalRows
            key={goal.id}
            goal={goal}
            busy={busy}
            save={save}
            open={opened === goal.id}
            toggle={() => open(opened === goal.id ? "" : goal.id)}
          />
        ))}
        <SettingsInputRow
          accessibilityLabel="새 목표"
          placeholder="예) 주 3회 30분씩 운동하기"
          maxLength={120}
          editable={!busy}
          value={text}
          onChangeText={edit}
        />
        {text.trim() ? (
          <SettingsRow
            tinted
            title="목표 추가"
            disabled={busy}
            onPress={() => void save({ action: "goal", text }, () => edit(""))}
          />
        ) : null}
      </SettingsGroup>
      <SettingsGroup
        label="다시 확인할 일"
        footer={
          chat
            ? undefined
            : linkChief
              ? "혼자 쓰는 공간의 비서에게 “내일 저녁에 항공권 값 다시 봐 줘”처럼 말하면 여기에 들어와요."
              : "오늘 → 더 보기 → 기억에서 “내 비서가 참고하기”를 켜면 비서에게 말해서 넣을 수 있어요."
        }
      >
        {followups.map(({ id, title, at, automatic }) => (
          <SettingsRow
            key={id}
            title={title}
            detail={automatic ? `${when(at)}, 비서가 예약` : when(at)}
            accessibilityHint="누르면 취소할 수 있어요."
            disabled={busy}
            onPress={() =>
              Alert.alert("다시 확인하지 않을까요?", title, [
                { text: "그대로 두기", style: "cancel" },
                {
                  text: "취소하기",
                  style: "destructive",
                  onPress: () => void save({ action: "cancelLater", id }),
                },
              ])
            }
          />
        ))}
        {chat ? (
          <SettingsRow
            key="ask"
            tinted
            title="비서에게 부탁하기"
            detail="예) 내일 저녁에 항공권 값 다시 봐 줘"
            onPress={() => chat("내일 저녁에 [볼 것] 다시 봐 줘")}
          />
        ) : followups.length ? null : (
          // 줄이 없으면 묶음이 통째로 사라져 아래 안내도 보이지 않는다.
          <SettingsRow key="none" title="예약한 일이 없어요" />
        )}
      </SettingsGroup>
    </>
  );
}

type GoalProps = { goal: Goal; busy: boolean; save: Save; open: boolean; toggle: () => void };
function GoalRows({ goal, busy, save, open, toggle }: GoalProps) {
  const c = useMobileTokens();
  const { id, title, progress } = goal;
  const color = progress === 100 ? c.success : c.link;
  const move = (value: number) =>
    void save({ action: "progress", id, value: Math.max(0, Math.min(100, value)) });
  const remove = () =>
    Alert.alert("목표를 지울까요?", title, [
      { text: "취소", style: "cancel" },
      {
        text: "삭제",
        style: "destructive",
        onPress: () => void save({ action: "removeGoal", id }),
      },
    ]);
  return (
    <>
      <SettingsRow
        title={title}
        value={`${progress}%`}
        chevron={open ? "down" : "right"}
        accessibilityState={{ expanded: open }}
        onPress={toggle}
      />
      {open ? (
        <View style={styles.detail}>
          <View style={[styles.bar, { backgroundColor: c.border }]}>
            <View style={[styles.bar, { backgroundColor: color, width: `${progress}%` }]} />
          </View>
          <View style={styles.actions}>
            {[
              { label: "−10%", to: progress - 10, off: progress === 0 },
              { label: "+10%", to: progress + 10, off: progress === 100 },
              { label: "완료", to: 100, off: progress === 100 },
            ].map(({ label, to, off }) => (
              <NativeActionButton
                key={label}
                fill={false}
                prominence="secondary"
                label={label}
                accessibilityLabel={`${title} ${label}`}
                disabled={busy || off}
                onPress={() => move(to)}
              />
            ))}
            <NativeActionButton
              fill={false}
              prominence="plain"
              label="삭제"
              accessibilityLabel={`${title} 삭제`}
              disabled={busy}
              onPress={remove}
            />
          </View>
          {progress === 100 ? (
            <Text style={[typeScale.footnote, { color: c.mutedForeground }]}>다 이뤘어요.</Text>
          ) : null}
        </View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  detail: { paddingHorizontal: 16, paddingBottom: 14, gap: 12 },
  bar: { height: 6, borderRadius: mobileRadius.pill },
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
});
