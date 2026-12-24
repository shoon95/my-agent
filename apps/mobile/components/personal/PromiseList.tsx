import { bestEffort } from "@rakazo/logging/best-effort";
import * as Clipboard from "expo-clipboard";
import { useState } from "react";
import { Alert, View } from "react-native";
import { openMailDraft } from "../../lib/platform/open-url";
import { FormModalSheet } from "../native/form-modal-sheet";
import { NativeActionButton } from "../native/native-action-button";
import {
  SettingsFooter,
  SettingsGroup,
  SettingsInputRow,
  SettingsRow,
  useStackedSettings,
} from "../settings/settings-group";

type Reply = {
  state: "none" | "writing" | "failed" | "ready";
  to: string;
  subject: string;
  text: string;
  at: number;
};
/** reply는 메일에서 온 것에만 있다. 옛 서버는 주지 않는다. */
type Promised = { id: string; text: string; detail: string; reply?: Reply };
/** 글은 서버가 만든다. removed는 목록에서 뺀 것 가운데 되살릴 수 있는 것이다. */
export type Promises = { summary: string; left: Promised[]; removed: Promised[] };
type Props = {
  kind: keyof typeof kinds;
  promises: Promises;
  busy: boolean;
  save: (action: object) => void;
};
type Draft = {
  name: string;
  /** 초안을 부르는 말. */
  label: string;
  reply: Reply;
  text: string;
  busy: boolean;
  edit: (text: string) => void;
  again: () => void;
};

/** 두 목록에서 다른 것. action은 서버가 아는 동작의 이름이고, label은 초안을 부르는 말이다. */
const kinds = {
  promises: {
    action: "promise",
    title: "하겠다고 한 일",
    label: "답장 초안",
    removed: "목록에서 뺀 일",
    footer:
      "보낸 메일과 회의록에서 찾은 문장이라 틀릴 수 있어요. 할 일이 아니면 ‘끝냈어요’를 눌러 주세요. 여기서 사라지고 아침 브리핑에도 나오지 않아요.",
    replyFooter:
      " ‘답장 초안’을 누르면 그 문장과 메일 제목, 보낸 날, 기한이 AI 모델 회사로 가요. 초안은 저절로 보내지 않아요.",
  },
  nudges: {
    action: "nudge",
    title: "답을 기다리는 메일",
    label: "다시 묻는 글",
    removed: "목록에서 뺀 메일",
    footer:
      "아침 브리핑에 적은 메일이에요. 답을 받았거나 더 기다리지 않으면 ‘끝냈어요’를 눌러 주세요. 받는 사람과 제목, 보낸 날, 다시 묻는 글을 저장하고, 알린 지 14일이 지나거나 메일 연결을 해제하면 지워요. 아침에 받은 편지함에서 답이 보여도 지워요.",
    replyFooter:
      " ‘다시 묻는 글’을 누르면 메일 제목과 보낸 날이 AI 모델 회사로 가요. 글은 저절로 보내지 않아요.",
  },
};
const draftHint = "글을 눌러 고칠 수 있어요. [ ] 안은 직접 채워 주세요.";

/** 다 쓴 초안. text는 사용자가 고친 글이다. 보내는 일은 사용자가 메일 앱에서 한다. */
function ReplyDraft({ name, label, reply, text, busy, edit, again }: Draft) {
  const [copied, setCopied] = useState<string>();
  const inset = useStackedSettings() ? 12 : 16;
  const copy = async () => {
    if (await bestEffort("copy reply draft", Clipboard.setStringAsync(text))) setCopied(text);
  };
  const open = async () => {
    if (!(await openMailDraft({ to: reply.to, subject: reply.subject, body: text })))
      Alert.alert("메일 앱을 열지 못했어요", "글을 복사해서 메일에 붙여 넣어 주세요.");
  };
  const askAgain = () =>
    Alert.alert(`${label}을 다시 쓸까요?`, "지금 글과 고친 글은 사라져요.", [
      { text: "취소", style: "cancel" },
      { text: "다시 쓰기", style: "destructive", onPress: again },
    ]);
  const button = (label: string, onPress: () => void, disabled = false) => (
    <NativeActionButton
      label={label}
      accessibilityLabel={`${name} ${label}`}
      prominence="plain"
      fill={false}
      disabled={disabled}
      onPress={onPress}
    />
  );
  return (
    <>
      <SettingsFooter>{draftHint}</SettingsFooter>
      <SettingsInputRow
        accessibilityLabel={`${name} ${label} 고치기`}
        multiline
        value={text}
        onChangeText={edit}
      />
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          columnGap: 20,
          paddingHorizontal: inset,
          paddingBottom: 8,
        }}
      >
        {button("메일 앱에서 열기", () => void open())}
        {button(copied === text ? "복사했어요" : "복사", () => void copy())}
        {button("다시 쓰기", askAgain, busy)}
      </View>
    </>
  );
}

/** 하겠다고 한 일이나 답을 기다리는 메일. 남은 것이 있을 때만 한 줄을 보인다. 목록은 마지막 것을 잘못 눌러도 되살릴 수 있게 열어 둔다. */
export function PromiseList({ kind, promises, busy, save }: Props) {
  const { action, title, label: draftLabel, footer, replyFooter, ...words } = kinds[kind];
  const [open, setOpen] = useState(false);
  // 고친 글은 창을 닫았다 열어도 남는다. 다시 쓰면 at이 바뀌어 새 글이 보인다.
  const [edits, setEdits] = useState<Record<string, string>>({});
  const { summary, left, removed } = promises;
  const button = ({ id, text }: Promised, label: string, to: string, disabled = busy) => (
    <NativeActionButton
      label={label}
      accessibilityLabel={`${text} ${label}`}
      prominence="plain"
      fill={false}
      disabled={disabled}
      onPress={() => save({ action, id, to })}
    />
  );
  const row = (item: Promised) => {
    const { id, text: name, detail, reply } = item;
    const draft = `${id} ${reply?.at}`;
    return (
      <View key={id}>
        <SettingsRow
          title={name}
          detail={
            reply?.state === "failed"
              ? `${detail}\n${draftLabel}을 쓰지 못했어요. 다시 눌러 주세요.`
              : detail
          }
          trailing={
            <View style={{ gap: 8 }}>
              {button(item, "끝냈어요", "remove")}
              {kind === "promises" ? button(item, "할 일에 넣기", "task") : null}
              {reply?.state === "writing" ? button(item, "쓰는 중", "reply", true) : null}
              {reply?.state === "none" || reply?.state === "failed"
                ? button(item, draftLabel, "reply")
                : null}
            </View>
          }
        />
        {reply?.state === "ready" ? (
          <ReplyDraft
            name={name}
            label={draftLabel}
            reply={reply}
            text={edits[draft] ?? reply.text}
            busy={busy}
            edit={(text) => setEdits((old) => ({ ...old, [draft]: text }))}
            again={() => save({ action, id, to: "reply" })}
          />
        ) : null}
      </View>
    );
  };
  return (
    <>
      {left.length ? (
        <SettingsGroup>
          <SettingsRow
            title={title}
            detail={summary}
            chevron="right"
            onPress={() => setOpen(true)}
          />
        </SettingsGroup>
      ) : null}
      {open ? (
        <FormModalSheet
          title={title}
          subtitle={summary}
          busy={busy}
          automaticallyAdjustKeyboardInsets
          onClose={() => setOpen(false)}
        >
          {left.length ? (
            <SettingsGroup footer={left.some(({ reply }) => reply) ? footer + replyFooter : footer}>
              {left.map(row)}
            </SettingsGroup>
          ) : null}
          {removed.length ? (
            <SettingsGroup label={words.removed}>
              {removed.map((item) => (
                <SettingsRow
                  key={item.id}
                  title={item.text}
                  detail={item.detail}
                  trailing={button(item, "되살리기", "restore")}
                />
              ))}
            </SettingsGroup>
          ) : null}
        </FormModalSheet>
      ) : null}
    </>
  );
}
