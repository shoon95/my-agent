import { mobileRadius, typeScale } from "@rakazo/ui-tokens";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { native, useMobileTokens } from "../../lib/native/native";
import { NativeActionButton } from "../native/native-action-button";
import { Chevron } from "../ui/row-accessories";
import { useAssistantChat } from "./assistant-chat";
import type { Day, Note, Save } from "./today-data";
import { askStates, noteCard, replyPrompt, when } from "./today-data";

const shown = 3;
type Props = { data: Pick<Day, "feed" | "working" | "enabled">; busy: boolean; save: Save };

/** 비서가 먼저 꺼낸 것들. 카드마다 내 비서의 대화로 답할 수 있다. */
export function AssistantNotes({ data, busy, save }: Props) {
  const c = useMobileTokens();
  const chat = useAssistantChat();
  const [all, showAll] = useState(false);
  const { feed, working, enabled } = data;
  const hint = [typeScale.secondary, { color: c.mutedForeground }];
  return (
    <>
      {working ? <Text style={hint}>남은 일과 회의 기록을 살펴보고 있어요.</Text> : null}
      {feed.length || working ? null : (
        <Text style={hint}>
          {enabled
            ? "지금은 새 소식이 없어요. 챙겨 줬으면 하는 일을 비서에게 말해 보세요."
            : "자동 제안이 꺼져 있어요. 아래 ‘비서가 알리는 방법’에서 켜면 먼저 챙겨 드려요."}
        </Text>
      )}
      {(all ? feed : feed.slice(0, shown)).map((note) => (
        <NoteCard
          key={note.id}
          note={note}
          busy={busy}
          reply={chat && (() => chat(replyPrompt(note), true))}
          act={(action) => void save({ ...action, id: note.id })}
        />
      ))}
      {!all && feed.length > shown ? (
        <NativeActionButton
          label={`${feed.length - shown}개 더 보기`}
          prominence="plain"
          fill={false}
          onPress={() => showAll(true)}
        />
      ) : null}
    </>
  );
}

type CardProps = { note: Note; busy: boolean; reply?: () => void; act: (action: object) => void };
function NoteCard({ note, busy, reply, act }: CardProps) {
  const c = useMobileTokens();
  const router = useRouter();
  const [expanded, expand] = useState(false);
  const { title, reason } = noteCard(note);
  const { ask, link } = note;
  const state = ask ? askStates[ask] : undefined;
  const button = { fill: false, style: styles.action, disabled: busy };
  return (
    <View style={[styles.card, { backgroundColor: native.groupedCell }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => expand(!expanded)}
        style={styles.text}
      >
        <View style={styles.title}>
          <Text
            selectable={expanded}
            // 까닭이 없는 긴 한 문장은 한 줄로 자르면 무슨 말인지 알 수 없다.
            numberOfLines={expanded ? undefined : reason ? 1 : 3}
            style={[typeScale.cardTitle, { color: c.foreground, flex: 1 }]}
          >
            {title}
          </Text>
          <Chevron expanded={expanded} />
        </View>
        {reason ? (
          <Text
            selectable={expanded}
            numberOfLines={expanded ? undefined : 2}
            style={[typeScale.secondary, { color: expanded ? c.foreground : c.mutedForeground }]}
          >
            {reason}
          </Text>
        ) : null}
        {expanded ? (
          <Text style={[typeScale.footnote, { color: c.mutedForeground }]}>{when(note.at)}</Text>
        ) : null}
      </Pressable>
      {ask && link ? (
        <Text selectable style={[typeScale.secondary, { color: c.foreground }]}>
          {link.replace("https://", "")}
        </Text>
      ) : null}
      {state ? (
        <Text style={[typeScale.footnote, { color: c.mutedForeground }]}>{state}</Text>
      ) : null}
      {ask === "asked" || ask === "approved" ? (
        <View style={styles.actions}>
          {ask === "asked" ? (
            <NativeActionButton
              {...button}
              label="참가"
              prominence="secondary"
              onPress={() => act({ action: "attend", to: "join" })}
            />
          ) : null}
          <NativeActionButton
            {...button}
            label={ask === "asked" ? "건너뛰기" : "참가 취소"}
            prominence="plain"
            onPress={() => act({ action: "attend", to: "skip" })}
          />
        </View>
      ) : (
        <View style={styles.actions}>
          {note.kind === "connection" ? (
            <NativeActionButton
              label="다시 연결"
              prominence="secondary"
              fill={false}
              style={styles.action}
              onPress={() =>
                router.push({ pathname: "/today", params: { section: "connections" } })
              }
            />
          ) : null}
          {reply ? (
            <NativeActionButton
              label="비서에게 답하기"
              accessibilityLabel={`${title} 비서에게 답하기`}
              prominence={note.kind === "connection" ? "plain" : "secondary"}
              fill={false}
              style={styles.action}
              onPress={reply}
            />
          ) : null}
          <NativeActionButton
            label="숨기기"
            accessibilityLabel={`${title} 숨기기`}
            prominence="plain"
            fill={false}
            style={styles.action}
            disabled={busy}
            onPress={() => act({ action: "hide" })}
          />
        </View>
      )}
    </View>
  );
}
const styles = StyleSheet.create({
  card: { borderRadius: mobileRadius.card, borderCurve: "continuous", padding: 16, gap: 12 },
  text: { gap: 6, minHeight: 44, justifyContent: "center" },
  title: { flexDirection: "row", alignItems: "center", gap: 8 },
  // 단추마다 높이가 달라 가운데를 맞춘다.
  action: { alignSelf: "center" },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 20,
    rowGap: 8,
  },
});
