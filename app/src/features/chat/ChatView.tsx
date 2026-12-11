import { router } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Modal, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ApprovalCard } from '@/features/approvals/ApprovalCard';
import { useThreadApprovals } from '@/features/approvals/hooks';
import type { ApprovalEntry } from '@/features/approvals/state';
import { AskCard } from '@/features/asks/AskCard';
import { type Ask, useThreadAsks } from '@/features/asks/hooks';
import { shownAskStatus } from '@/features/asks/state';
import { AssistantPicker } from '@/features/chat/AssistantPicker';
import type { Handoff } from '@/features/browser/api';
import { HandoffCard } from '@/features/browser/HandoffCard';
import { useThreadHandoffs } from '@/features/browser/hooks';
import { LoginCard } from '@/features/logins/LoginCard';
import { useThreadLogins } from '@/features/logins/hooks';
import type { LoginEntry } from '@/features/logins/state';
import { Avatar, Button, ErrorText, botColor } from '@/shared/ui/ui';
import { botsApi } from '@/features/bots/api';
import { chatApi, type Task } from '@/features/chat/api';
import { useAuth } from '@/features/auth/auth';
import { useBotNames, useChat, useThread } from '@/features/chat/chat';
import { isBusy, lastMessage, type SendFailure, sendFailure, type Thread } from '@/features/chat/state';
import { radius, space, text, useTheme } from '@/shared/ui/theme';
import { useNow } from '@/shared/ui/useNow';

type Row =
  | { kind: 'msg'; key: string; role: 'user' | 'assistant'; text: string; pending?: boolean }
  | { kind: 'task'; key: string; task: Task }
  | { kind: 'approval'; key: string; approval: ApprovalEntry }
  | { kind: 'login'; key: string; request: LoginEntry }
  | { kind: 'handoff'; key: string; handoff: Handoff }
  | { kind: 'ask'; key: string; ask: Ask };

/** 저장을 기다리는 내 메시지. after는 보낼 때 마지막 메시지 id다. */
type Sending = { text: string; after: number };

const TASK_LABEL: Record<Task['status'], string> = { running: '진행 중', waiting_approval: '승인 기다리는 중', done: '끝났어요', failed: '실패' };

/** 첫 대화 화면에 보이는 연결 카드. 누르면 연결 화면(Google 계정 연결)으로 간다. */
const CONNECT_CARDS = [
  { key: 'gcal', title: 'Google 캘린더', body: '일정을 보고 아침마다 정리해 드려요.' },
  { key: 'gmail', title: 'Gmail', body: '중요한 메일만 골라 알려 드려요.' },
];

/** 봇 하나와의 대화. 답은 이벤트 채널로 받으므로 다른 봇이 답하는 동안에도 보내고 볼 수 있다. */
export function ChatView({ botId }: { botId: string }) {
  const c = useTheme();
  const { token, user, avatarColor, setAvatar } = useAuth();
  const { bots, reloadBots, received } = useChat();
  const { thread, failed, reload } = useThread(botId);
  const approvals = useThreadApprovals(botId);
  const logins = useThreadLogins(botId);
  const handoffs = useThreadHandoffs(botId);
  const asks = useThreadAsks(botId);
  const botName = useBotNames();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState<Sending | null>(null);
  const [error, setError] = useState<SendFailure | null>(null);
  const list = useRef<FlatList<Row>>(null);

  const bot = bots?.find((b) => b.id === botId);
  const name = bot?.name ?? (botId === 'assistant' ? '비서' : botId);
  const isAssistant = botId === 'assistant';
  const color = botColor(botId, avatarColor);
  const busy = isBusy(thread);
  const rows = useMemo(() => toRows(thread, approvals, logins, handoffs, asks, sending), [thread, approvals, logins, handoffs, asks, sending]);

  async function send() {
    const body = draft.trim();
    if (!token || !body || sending) return;
    setDraft('');
    setError(null);
    setSending({ text: body, after: lastMessage(thread)?.id ?? 0 });
    try {
      received(await chatApi.sendChat(token, botId, body));
    } catch (e) {
      // 저장되기 전에 실패했으니 보낸 것처럼 보이지 않게 입력창 글을 돌려 놓는다(하루 한도로 거절돼도 같다).
      setError(sendFailure(e));
      setDraft(body);
    } finally {
      setSending(null);
    }
  }

  const shownError = error?.message ?? thread.error;
  const owner = user?.name ? `${user.name}님의 비서` : '나의 비서';
  const waiting = approvals.some((a) => a.status === 'pending');
  const loginWaiting = logins.some((r) => r.status === 'pending');
  const loggingIn = logins.some((r) => r.status === 'answered');
  const helpWaiting = handoffs.some((h) => h.status === 'pending' || h.status === 'active');
  // 서버는 만료될 때 알리지 않으니, 카드와 같이 만료 시각을 보고 판단한다(기다리는 카드가 있을 때만 시각을 다시 잰다).
  const askNow = useNow(asks.some((a) => a.status === 'pending'));
  const askWaiting = asks.some((a) => shownAskStatus(a, askNow) === 'pending');
  const subtitle = waiting ? '승인을 기다리는 중' : askWaiting ? '질문에 답을 기다리는 중' : helpWaiting ? '브라우저 도움을 기다리는 중' : loginWaiting ? '로그인을 기다리는 중' : loggingIn ? '로그인하는 중…' : busy ? '답을 쓰는 중…' : isAssistant ? `${owner} · 눌러서 바꾸기` : (bot?.title ?? '');

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.sm, borderBottomWidth: 1, borderBottomColor: c.line }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="봇 목록으로"
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
          hitSlop={12}
          style={{ padding: space.sm }}
        >
          <Text style={[text.small, { color: c.muted }]}>목록</Text>
        </Pressable>
        <Pressable
          accessibilityRole={isAssistant ? 'button' : undefined}
          accessibilityLabel={isAssistant ? '비서 이름과 얼굴 바꾸기' : undefined}
          disabled={!isAssistant}
          onPress={() => setEditing(true)}
          style={({ pressed }) => ({ flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.md, opacity: pressed ? 0.7 : 1 })}
        >
          <Avatar name={name} color={color} size={36} />
          <View style={{ flex: 1 }}>
            <Text style={[text.heading, { color: c.ink }]}>{name}</Text>
            <Text style={[text.small, { color: c.muted }]} numberOfLines={1}>
              {subtitle}
            </Text>
          </View>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${name} 예약 보기`}
          onPress={() => router.push({ pathname: '/routines', params: { botId } })}
          hitSlop={12}
          style={{ padding: space.sm }}
        >
          <Text style={[text.small, { color: c.muted }]}>예약</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${name} 설정`}
          onPress={() => router.push({ pathname: '/bots/[id]', params: { id: botId } })}
          hitSlop={12}
          style={{ padding: space.sm }}
        >
          <Text style={[text.small, { color: c.muted }]}>설정</Text>
        </Pressable>
      </View>

      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <FlatList
          ref={list}
          keyboardShouldPersistTaps="handled"
          data={rows}
          keyExtractor={(r) => r.key}
          contentContainerStyle={{ padding: space.lg, gap: space.md, flexGrow: 1 }}
          onContentSizeChange={() => list.current?.scrollToEnd({ animated: true })}
          ListEmptyComponent={
            failed ? (
              <View style={{ gap: space.md, paddingTop: space.xl, alignItems: 'flex-start' }}>
                <Text style={[text.body, { color: c.muted }]}>대화를 불러오지 못했어요.</Text>
                <Button label="다시 불러오기" variant="outline" onPress={reload} />
              </View>
            ) : thread.loaded && isAssistant ? (
              <Welcome name={name} userName={user?.name ?? ''} />
            ) : undefined
          }
          renderItem={({ item }) =>
            item.kind === 'task' ? (
              <TaskChip task={item.task} />
            ) : item.kind === 'approval' ? (
              <ApprovalCard approval={item.approval} botName={botName(item.approval.botId)} />
            ) : item.kind === 'handoff' ? (
              <HandoffCard handoff={item.handoff} botName={botName(item.handoff.botId)} />
            ) : item.kind === 'ask' ? (
              <AskCard ask={item.ask} botName={botName(item.ask.botId)} />
            ) : item.kind === 'login' ? (
              <LoginCard request={item.request} botName={botName(item.request.botId)} />
            ) : (
              <Bubble row={item} />
            )
          }
        />
        {error?.limit ? (
          <LimitNotice message={error.message} />
        ) : shownError ? (
          <Text accessibilityRole="alert" style={[text.small, { color: c.danger, paddingHorizontal: space.lg, paddingBottom: space.sm }]}>
            {shownError}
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
            placeholder={`${name}에게 말하기`}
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
            disabled={!draft.trim() || !!sending}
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
          name={name}
          color={color}
          onClose={() => setEditing(false)}
          onSaved={async (col) => {
            void reloadBots();
            await setAvatar(col);
            setEditing(false);
          }}
        />
      ) : null}
    </SafeAreaView>
  );
}

/** 하루 한도를 다 써서 보내지 못했을 때: 서버가 준 안내(다시 열리는 시각)와 사용량 화면으로 가는 버튼. 입력한 글은 그대로 남는다. */
function LimitNotice({ message }: { message: string }) {
  const c = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.md,
        marginHorizontal: space.lg,
        marginBottom: space.sm,
        paddingHorizontal: space.md,
        paddingVertical: space.sm,
        borderRadius: radius.card,
        borderWidth: 1,
        borderColor: c.danger,
        backgroundColor: c.surface,
      }}
    >
      <Text accessibilityRole="alert" style={[text.small, { flex: 1, color: c.ink }]}>
        {message}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="사용량과 한도 보기"
        onPress={() => router.push('/usage')}
        hitSlop={8}
        style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}
      >
        <Text style={[text.small, { color: c.accent, fontWeight: '600' }]}>사용량 보기</Text>
      </Pressable>
    </View>
  );
}

/** 비서 이름(직접 입력)과 얼굴 색을 언제든 바꾸는 창. 이름은 서버에 저장해 모든 기기에 같게 보인다. */
function EditAssistant(props: {
  token: string;
  name: string;
  color: string;
  onClose: () => void;
  onSaved: (color: string) => void | Promise<void>;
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
      await botsApi.updateBot(props.token, 'assistant', { name: next });
      await props.onSaved(color);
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
        <Pressable
          key={card.key}
          accessibilityRole="button"
          accessibilityLabel={`${card.title} 연결하러 가기`}
          onPress={() => router.push('/connections')}
          style={({ pressed }) => ({ borderWidth: 1, borderColor: c.line, borderRadius: radius.card, padding: space.lg, gap: space.xs, backgroundColor: c.surface, opacity: pressed ? 0.7 : 1 })}
        >
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text style={[text.heading, { color: c.ink }]}>{card.title}</Text>
            <Text style={[text.small, { color: c.accent, fontWeight: '600' }]}>연결하기</Text>
          </View>
          <Text style={[text.small, { color: c.muted }]}>{card.body}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/** 메시지, 맡긴 일, 승인·로그인·브라우저 도움 요청·묻기 카드를 시간 순으로 늘어놓고, 저장을 기다리는 내 메시지와 쓰는 중인 답을 뒤에 붙인다. */
function toRows(thread: Thread, approvals: ApprovalEntry[], logins: LoginEntry[], handoffs: Handoff[], asks: Ask[], sending: Sending | null): Row[] {
  const items: { at: number; row: Row }[] = [
    ...thread.messages.map((m) => ({ at: m.createdAt, row: { kind: 'msg', key: `m-${m.id}`, role: m.role, text: m.text } as Row })),
    ...Object.values(thread.tasks).map((t) => ({ at: t.createdAt, row: { kind: 'task', key: `task-${t.id}`, task: t } as Row })),
    ...approvals.map((a) => ({ at: a.createdAt, row: { kind: 'approval', key: `approval-${a.id}`, approval: a } as Row })),
    ...logins.map((r) => ({ at: r.createdAt, row: { kind: 'login', key: `login-${r.id}`, request: r } as Row })),
    ...handoffs.map((h) => ({ at: h.createdAt, row: { kind: 'handoff', key: `handoff-${h.id}`, handoff: h } as Row })),
    ...asks.map((a) => ({ at: a.createdAt, row: { kind: 'ask', key: `ask-${a.id}`, ask: a } as Row })),
  ];
  const rows = items.sort((a, b) => a.at - b.at).map((i) => i.row);
  // 이벤트 채널로 저장된 메시지가 먼저 왔으면 같은 말풍선을 두 번 보이지 않는다.
  if (sending && !thread.messages.some((m) => m.id > sending.after && m.role === 'user' && m.text === sending.text)) {
    rows.push({ kind: 'msg', key: 'sending', role: 'user', text: sending.text });
  }
  for (const [runId, live] of Object.entries(thread.live)) {
    rows.push({ kind: 'msg', key: `live-${runId}`, role: 'assistant', text: live.text, pending: true });
  }
  return rows;
}
