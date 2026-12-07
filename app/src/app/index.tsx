import { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Modal, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AssistantPicker } from '@/components/AssistantPicker';
import { Avatar, Button, ErrorText } from '@/components/ui';
import { api, chatStream, type Message, type Task } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { AVATAR_COLORS, radius, space, text, useTheme } from '@/theme';

type Row =
  | { kind: 'msg'; key: string; role: 'user' | 'assistant'; text: string; pending?: boolean }
  | { kind: 'task'; key: string; task: Task };

const TASK_LABEL: Record<Task['status'], string> = {
  running: '진행 중',
  waiting_approval: '승인 기다리는 중',
  done: '끝났어요',
  failed: '실패',
};

/** 첫 대화 화면에 보이는 연결 카드(Pickle 방식). 실제 연결은 3단계에서 붙인다. */
const CONNECT_CARDS = [
  { key: 'gcal', title: 'Google 캘린더', body: '일정을 보고 아침마다 정리해 드려요.' },
  { key: 'gmail', title: 'Gmail', body: '중요한 메일만 골라 알려 드려요.' },
];

export default function Chat() {
  const c = useTheme();
  const { token, user, avatarColor, signOut, setAvatar } = useAuth();
  const [editing, setEditing] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [assistantName, setAssistantName] = useState('비서');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const list = useRef<FlatList<Row>>(null);

  const load = useCallback(async () => {
    if (!token) return;
    setLoadFailed(false);
    try {
      const { messages } = await api.messages(token);
      setRows(messages.map(toRow));
      setLoaded(true);
    } catch {
      // 불러오기에 실패하면 첫 화면 안내를 띄우지 않고 다시 불러오기를 보여 준다.
      setLoadFailed(true);
    }
  }, [token]);

  useEffect(() => {
    void load();
    if (token) {
      // 비서 이름은 서버의 봇 정의에서 읽는다(다른 기기에서 바꿔도 같게 보이도록).
      api
        .bots(token)
        .then(({ bots }) => {
          const name = bots.find((b) => b.id === 'assistant')?.name;
          if (name) setAssistantName(name);
        })
        .catch(() => {});
    }
  }, [load, token]);

  async function send() {
    const textToSend = draft.trim();
    if (!token || !textToSend || sending) return;
    setDraft('');
    setError(null);
    setSending(true);
    const pendingKey = `pending-${Date.now()}`;
    setRows((r) => [
      ...r,
      { kind: 'msg', key: `${pendingKey}-u`, role: 'user', text: textToSend },
      { kind: 'msg', key: pendingKey, role: 'assistant', text: '', pending: true },
    ]);
    let saved = false;
    await chatStream(token, textToSend, {
      onUser: () => {
        saved = true;
      },
      onText: (t) =>
        setRows((r) => r.map((row) => (row.key === pendingKey && row.kind === 'msg' ? { ...row, text: row.text + t } : row))),
      onTask: (task) =>
        setRows((r) => {
          const key = `task-${task.id}`;
          const exists = r.some((row) => row.key === key);
          const next: Row = { kind: 'task', key, task };
          if (exists) return r.map((row) => (row.key === key ? next : row));
          const at = r.findIndex((row) => row.key === pendingKey);
          return at < 0 ? [...r, next] : [...r.slice(0, at), next, ...r.slice(at)];
        }),
      onDone: (m) =>
        setRows((r) => r.map((row) => (row.key === pendingKey ? { kind: 'msg', key: `m-${m.id}`, role: 'assistant', text: m.text } : row))),
      onError: (message) => {
        setError(message);
        if (!saved) {
          // 서버에 닿기 전에 실패했으면 보낸 것처럼 보이지 않게 내 말풍선을 거두고 입력창 글을 돌려 놓는다.
          setRows((r) => r.filter((row) => row.key !== pendingKey && row.key !== `${pendingKey}-u`));
          setDraft(textToSend);
        } else {
          setRows((r) => r.filter((row) => !(row.key === pendingKey && row.kind === 'msg' && !row.text)));
        }
      },
    });
    setSending(false);
  }

  const color = avatarColor ?? AVATAR_COLORS[0];
  const empty = loaded && rows.length === 0;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.md,
          paddingHorizontal: space.lg,
          paddingVertical: space.md,
          borderBottomWidth: 1,
          borderBottomColor: c.line,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="비서 이름과 얼굴 바꾸기"
          onPress={() => setEditing(true)}
          style={({ pressed }) => ({ flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.md, opacity: pressed ? 0.7 : 1 })}
        >
          <Avatar name={assistantName} color={color} size={36} />
          <View style={{ flex: 1 }}>
            <Text style={[text.heading, { color: c.ink }]}>{assistantName}</Text>
            <Text style={[text.small, { color: c.muted }]}>
              {sending ? '답을 쓰는 중…' : `${user?.name ? `${user.name}님의 비서` : '나의 비서'} · 눌러서 바꾸기`}
            </Text>
          </View>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={signOut} hitSlop={12} style={{ padding: space.sm }}>
          <Text style={[text.small, { color: c.muted }]}>로그아웃</Text>
        </Pressable>
      </View>

      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <FlatList
          ref={list}
          data={rows}
          keyExtractor={(r) => r.key}
          contentContainerStyle={{ padding: space.lg, gap: space.md, flexGrow: 1 }}
          onContentSizeChange={() => list.current?.scrollToEnd({ animated: true })}
          ListEmptyComponent={
            loadFailed ? (
              <View style={{ gap: space.md, paddingTop: space.xl, alignItems: 'flex-start' }}>
                <Text style={[text.body, { color: c.muted }]}>대화를 불러오지 못했어요.</Text>
                <Button label="다시 불러오기" variant="outline" onPress={() => void load()} />
              </View>
            ) : empty ? (
              <Welcome name={assistantName} userName={user?.name ?? ''} />
            ) : undefined
          }
          renderItem={({ item }) => (item.kind === 'task' ? <TaskChip task={item.task} /> : <Bubble row={item} />)}
        />
        {error ? (
          <Text accessibilityRole="alert" style={[text.small, { color: c.danger, paddingHorizontal: space.lg, paddingBottom: space.sm }]}>
            {error}
          </Text>
        ) : null}
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'flex-end',
            gap: space.sm,
            padding: space.md,
            borderTopWidth: 1,
            borderTopColor: c.line,
            backgroundColor: c.bg,
          }}
        >
          <TextInput
            value={draft}
            onChangeText={setDraft}
            placeholder={`${assistantName}에게 말하기`}
            placeholderTextColor={c.muted}
            multiline
            accessibilityLabel="메시지 입력"
            style={[
              text.body,
              {
                flex: 1,
                maxHeight: 140,
                minHeight: 44,
                borderRadius: radius.control,
                borderWidth: 1,
                borderColor: c.line,
                backgroundColor: c.surface,
                color: c.ink,
                paddingHorizontal: space.md,
                paddingTop: space.sm + 2,
                paddingBottom: space.sm + 2,
              },
            ]}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="보내기"
            onPress={send}
            disabled={!draft.trim() || sending}
            style={({ pressed }) => ({
              height: 44,
              paddingHorizontal: space.lg,
              borderRadius: radius.control,
              backgroundColor: c.accent,
              justifyContent: 'center',
              opacity: !draft.trim() || sending ? 0.4 : pressed ? 0.75 : 1,
            })}
          >
            <Text style={[text.heading, { color: c.onAccent }]}>보내기</Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
      {editing && token ? (
        <EditAssistant
          token={token}
          name={assistantName}
          color={color}
          onClose={() => setEditing(false)}
          onSaved={async (n, col) => {
            setAssistantName(n);
            await setAvatar(col);
            setEditing(false);
          }}
        />
      ) : null}
    </SafeAreaView>
  );
}

/** 비서 이름(직접 입력)과 얼굴 색을 언제든 바꾸는 창. 이름은 서버에 저장해 모든 기기에 같게 보인다. */
function EditAssistant(props: {
  token: string;
  name: string;
  color: string;
  onClose: () => void;
  onSaved: (name: string, color: string) => void | Promise<void>;
}) {
  const c = useTheme();
  const [name, setName] = useState(props.name);
  const [color, setColor] = useState(props.color);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    const next = name.trim();
    if (!next) return setError('이름을 입력해 주세요.');
    setBusy(true);
    setError(null);
    try {
      await api.updateBot(props.token, 'assistant', { name: next });
      await props.onSaved(next, color);
    } catch {
      setError('저장하지 못했어요. 잠시 뒤 다시 해 주세요.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal visible animationType="slide" onRequestClose={props.onClose} transparent={false}>
      <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
        <ScrollView contentContainerStyle={{ padding: space.xl, gap: space.xxl }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <Text style={[text.title, { color: c.ink }]}>비서 바꾸기</Text>
            <Pressable accessibilityRole="button" onPress={props.onClose} hitSlop={12} style={{ padding: space.sm }}>
              <Text style={[text.body, { color: c.muted }]}>닫기</Text>
            </Pressable>
          </View>
          <AssistantPicker name={name} color={color} onName={setName} onColor={setColor} />
          <View style={{ gap: space.sm }}>
            <ErrorText message={error} />
            <Button label="저장" onPress={save} loading={busy} />
          </View>
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

function Bubble({ row }: { row: Extract<Row, { kind: 'msg' }> }) {
  const c = useTheme();
  const mine = row.role === 'user';
  return (
    <View
      style={{
        alignSelf: mine ? 'flex-end' : 'flex-start',
        maxWidth: '84%',
        backgroundColor: mine ? c.accent : c.bubbleBot,
        borderRadius: radius.bubble,
        paddingHorizontal: space.lg,
        paddingVertical: space.md - 2,
      }}
    >
      <Text selectable style={[text.body, { color: mine ? c.onAccent : c.ink }]}>
        {row.text || (row.pending ? '…' : '')}
      </Text>
    </View>
  );
}

function TaskChip({ task }: { task: Task }) {
  const c = useTheme();
  return (
    <View
      accessibilityLabel={`${task.botId}에게 맡긴 일 ${task.title} ${TASK_LABEL[task.status]}`}
      style={{
        alignSelf: 'flex-start',
        flexDirection: 'row',
        gap: space.sm,
        borderWidth: 1,
        borderColor: c.line,
        borderRadius: radius.card,
        paddingHorizontal: space.md,
        paddingVertical: space.sm,
      }}
    >
      <Text style={[text.small, { color: c.muted }]}>맡긴 일</Text>
      <Text style={[text.small, { color: c.ink, flexShrink: 1 }]} numberOfLines={1}>
        {task.title}
      </Text>
      <Text style={[text.small, { color: task.status === 'failed' ? c.danger : c.accent }]}>{TASK_LABEL[task.status]}</Text>
    </View>
  );
}

function Welcome({ name, userName }: { name: string; userName: string }) {
  const c = useTheme();
  return (
    <View style={{ gap: space.lg, paddingTop: space.xl }}>
      <View style={{ alignSelf: 'flex-start', maxWidth: '88%', backgroundColor: c.bubbleBot, borderRadius: radius.bubble, padding: space.lg }}>
        <Text style={[text.body, { color: c.ink }]}>
          {userName ? `${userName}님, ` : ''}안녕하세요. {name}예요. 궁금한 걸 묻거나 일을 맡겨 주세요. 조사는 리서처에게, 코드는 개발자에게 나눠
          맡기고 결과를 정리해 드릴게요.
        </Text>
      </View>
      <Text style={[text.small, { color: c.muted }]}>연결하면 더 많은 걸 할 수 있어요</Text>
      {CONNECT_CARDS.map((card) => (
        <View key={card.key} style={{ borderWidth: 1, borderColor: c.line, borderRadius: radius.card, padding: space.lg, gap: space.xs, backgroundColor: c.surface }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text style={[text.heading, { color: c.ink }]}>{card.title}</Text>
            <Text style={[text.small, { color: c.muted }]}>곧 연결할 수 있어요</Text>
          </View>
          <Text style={[text.small, { color: c.muted }]}>{card.body}</Text>
        </View>
      ))}
    </View>
  );
}

function toRow(m: Message): Row {
  return { kind: 'msg', key: `m-${m.id}`, role: m.role, text: m.text };
}

