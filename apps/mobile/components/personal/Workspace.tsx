import { useRouter } from "expo-router";
import { useState } from "react";
import { Alert, Pressable, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";
import { openExternalUrl } from "../../lib/platform/open-url";
import { NativeActionButton as Button } from "../native/native-action-button";
import { NativeSymbol } from "../native/native-symbol";

export type WorkspaceData = {
  linkChief: boolean;
  newsTopic: string;
  inputs: { id: string; kind: string; label: string; body: string; at: number }[];
  items: { id: string; kind: string; title: string; body: string; created: number }[];
  attention: {
    id: string;
    status: string;
    bot: string;
    title: string;
    thread: string;
    botId: string;
    spaceId: string;
    groupId: string | null;
  }[];
  work: {
    id: string;
    title: string;
    room: string;
    kind: string;
    state: string;
    detail: string;
    attempts: number;
  }[];
};
type Save = (action: object, done?: () => void) => Promise<void>;
export function Workspace({
  data,
  busy,
  save,
  children,
}: {
  children: React.ReactNode;
  data: WorkspaceData;
  busy: boolean;
  save: Save;
}) {
  const c = useMobileTokens(),
    router = useRouter();
  const [section, choose] = useState("피드");
  const [text, edit] = useState(""),
    [topic, change] = useState<string | null>(null);
  const [draft, ask] = useState(""),
    [selected, select] = useState("");
  const fg = { color: c.foreground },
    dim = { color: c.mutedForeground, fontSize: 14, lineHeight: 21 };
  const field = [styles.input, fg, { borderColor: c.border }];
  const pending = data.work.filter((w) => !["done", "cancelled"].includes(w.state));
  const material = data.items.filter((item) =>
    section === "아이디어" ? item.kind === "idea" : item.kind !== "idea",
  );
  const action = (label: string, fn: () => void) => (
    <Button disabled={busy} fill={false} prominence="plain" label={label} onPress={fn} />
  );
  function prepare(title: string) {
    void save({ action: "prepare", text: title.slice(0, 350) }, () => {
      ask("");
      choose("작업");
    });
  }
  return (
    <>
      <View style={styles.row}>
        {["피드", "자료", "아이디어", "작업", "기억"].map((v) => {
          const count = v === "작업" ? pending.length + data.attention.length : 0;
          return (
            <Pressable
              key={v}
              accessibilityRole="tab"
              accessibilityState={{ selected: section === v }}
              onPress={() => {
                choose(v);
                select("");
              }}
              style={{
                minHeight: 42,
                justifyContent: "center",
                borderBottomWidth: 2,
                borderColor: section === v ? c.foreground : "transparent",
              }}
            >
              <Text
                style={{
                  color: section === v ? c.foreground : c.mutedForeground,
                  fontWeight: "600",
                  fontSize: 15,
                }}
              >
                {v}
                {count ? " " + count : ""}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {section === "피드" ? (
        children
      ) : section === "작업" ? (
        <>
          {data.attention.map((r) => (
            <Pressable
              accessibilityRole="button"
              key={r.id}
              style={styles.block}
              onPress={() => {
                const params = { threadId: r.thread, spaceId: r.spaceId, name: r.bot };
                if (r.groupId)
                  router.push({
                    pathname: "/group-thread",
                    params: { ...params, groupId: r.groupId },
                  });
                else router.push({ pathname: "/thread", params: { ...params, botId: r.botId } });
              }}
            >
              <View style={styles.row}>
                <Text style={[dim, { flex: 1 }]}>
                  {r.bot} ·{" "}
                  {r.status === "failed"
                    ? "실패 내역 보기"
                    : r.status === "waiting_takeover"
                      ? "직접 조작 필요"
                      : "응답 또는 승인 대기"}
                </Text>
                <NativeSymbol ios="chevron.right" android="chevron-forward" />
              </View>
              <Text numberOfLines={2} style={[styles.title, fg]}>
                {r.title || "대화에서 확인하기"}
              </Text>
            </Pressable>
          ))}
          {data.work.map((w) => (
            <View key={w.id} style={styles.block}>
              <Text style={[styles.title, fg]}>{w.title}</Text>
              <Text style={dim}>
                {w.detail}
                {w.attempts > 1 ? " · " + w.attempts + "회 시도" : ""}
              </Text>
              {w.kind === "media"
                ? action("회의 열기", () =>
                    router.push({ pathname: "/moa", params: { record: w.room } }),
                  )
                : w.state === "paused" && w.kind !== "brief"
                  ? action("이어서 진행", () => void save({ action: "resumeWork", id: w.id }))
                  : ["retry", "pending", "running"].includes(w.state)
                    ? action("중지", () => void save({ action: "stopWork", id: w.id }))
                    : null}
            </View>
          ))}
          {!data.work.length && !data.attention.length ? (
            <Text style={dim}>기다리는 일이 없어요.</Text>
          ) : null}
        </>
      ) : section === "기억" ? (
        <>
          <View style={styles.row}>
            <Text style={[styles.title, fg]}>Chief와 개인 기록 연결</Text>
            <Switch
              accessibilityLabel="Chief와 개인 기록 연결"
              value={data.linkChief}
              disabled={busy}
              onValueChange={(enabled) => void save({ action: "linkChief", enabled })}
            />
          </View>
          <Text style={dim}>
            나 혼자 있는 공간에서 Chief가 회의, 대화, 목표와 연결 자료를 참고해요. 연락처와 알림 등
            최근 자료는 3일간 참고해요.
          </Text>
          <TextInput
            value={text}
            onChangeText={edit}
            maxLength={500}
            multiline
            style={field}
            placeholder="기억할 선호나 약속"
            placeholderTextColor={c.mutedForeground}
            accessibilityLabel="기억할 내용"
          />
          <Button
            label="기억하기"
            disabled={busy || !text.trim()}
            onPress={() => void save({ action: "memory", text }, () => edit(""))}
          />
          {data.inputs.map((r) => (
            <View key={r.id} style={styles.block}>
              <View style={styles.row}>
                <Text style={[dim, { flex: 1 }]}>{r.label}</Text>
                {action("지우기", () => void save({ action: "forget", id: r.id }))}
              </View>
              <Text selectable style={[styles.body, fg]}>
                {r.body}
              </Text>
              <Text style={dim}>{new Date(r.at).toLocaleString("ko-KR")}</Text>
              {r.kind === "mail"
                ? action("답장 초안 만들기", () =>
                    prepare("이 메일의 답장 초안을 작성해 줘. " + r.body),
                  )
                : null}
            </View>
          ))}
        </>
      ) : (
        <>
          {section === "자료" ? (
            <>
              <TextInput
                style={field}
                value={draft}
                onChangeText={ask}
                multiline
                maxLength={350}
                accessibilityLabel="준비할 자료"
                placeholder="예) 금요일 회의 발표 자료를 준비해 줘"
                placeholderTextColor={c.mutedForeground}
              />
              {draft.trim() ? (
                <Button label="자료 준비" disabled={busy} onPress={() => prepare(draft)} />
              ) : null}
            </>
          ) : null}
          {!material.length ? (
            <Text style={dim}>
              {section === "아이디어"
                ? "목표와 관심사에 맞는 제안이 생기면 여기에 모아둘게요."
                : "준비한 초안과 관심사 소식이 여기에 모여요."}
            </Text>
          ) : null}
          {material.map((item) => {
            const expanded = selected === item.id;
            const links =
              item.kind === "news" ? (item.body.match(/https:\/\/[^\s<>\])]+/g) ?? []) : [];
            return (
              <View
                key={item.id}
                style={[
                  styles.block,
                  {
                    borderTopWidth: StyleSheet.hairlineWidth,
                    borderColor: c.border,
                    paddingTop: 14,
                  },
                ]}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded }}
                  onPress={() => select(expanded ? "" : item.id)}
                  style={styles.block}
                >
                  <Text style={dim}>
                    {item.kind === "news"
                      ? "관심 소식"
                      : item.kind === "draft"
                        ? "준비한 자료"
                        : "아이디어"}{" "}
                    · {new Date(item.created).toLocaleDateString("ko-KR")}
                  </Text>
                  <View style={styles.row}>
                    <Text style={[styles.title, fg, { flex: 1 }]}>{item.title}</Text>
                    <NativeSymbol
                      android={expanded ? "chevron-up" : "chevron-down"}
                      ios={expanded ? "chevron.up" : "chevron.down"}
                    />
                  </View>
                </Pressable>
                <Text
                  selectable={expanded}
                  style={[styles.body, fg]}
                  numberOfLines={expanded ? undefined : 3}
                >
                  {item.body}
                </Text>
                {expanded
                  ? links.map((url, i) => (
                      <Button
                        key={i}
                        prominence="plain"
                        label={"출처 " + (i + 1) + " 열기"}
                        onPress={() => void openExternalUrl(url)}
                      />
                    ))
                  : null}
                <View style={styles.row}>
                  {item.kind === "idea"
                    ? action("자료로 준비", () => prepare(item.title + " " + item.body))
                    : null}
                  {expanded
                    ? action("삭제", () =>
                        Alert.alert("자료를 지울까요?", item.title, [
                          { text: "취소", style: "cancel" },
                          {
                            text: "삭제",
                            style: "destructive",
                            onPress: () => void save({ action: "deleteItem", id: item.id }),
                          },
                        ]),
                      )
                    : null}
                </View>
              </View>
            );
          })}
          {section === "자료" ? (
            <>
              <Text style={[styles.title, fg]}>관심 소식</Text>
              <Text style={dim}>
                이 주제만 공개 웹에서 검색해요. 비우고 저장하면 검색을 멈춰요.
              </Text>
              <TextInput
                accessibilityLabel="공개 검색 주제"
                style={field}
                placeholder="예) 안드로이드 개발 소식"
                placeholderTextColor={c.mutedForeground}
                value={topic ?? data.newsTopic}
                maxLength={90}
                onChangeText={change}
              />
              {topic !== null && topic !== data.newsTopic ? (
                <Button
                  disabled={busy}
                  label={topic.trim() ? "검색하고 저장" : "검색 중지"}
                  onPress={() =>
                    void save({ action: "newsTopic", text: topic }, () => change(null))
                  }
                />
              ) : null}
            </>
          ) : null}
        </>
      )}
    </>
  );
}
const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    flexWrap: "wrap",
  },
  input: {
    borderRadius: 15,
    minHeight: 49,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
  },
  title: { fontSize: 16, fontWeight: "600", lineHeight: 23 },
  block: { gap: 6 },
  body: { fontSize: 15, lineHeight: 23 },
});
