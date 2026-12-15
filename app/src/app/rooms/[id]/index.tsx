import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Pressable, ScrollView, Text, TextInput, type TextInputInstance, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useBotInfo, useRoom } from '@/features/rooms/hooks';
import { insertMention, mentionCandidates, mentionQuery } from '@/features/rooms/mention';
import { RoomBubble } from '@/features/rooms/parts';
import { answeringNames, type RoomMessage } from '@/features/rooms/state';
import { radius, space, text, useTheme } from '@/shared/ui/theme';
import { Avatar, Button, ErrorText, LoadFailed, ScreenHeader } from '@/shared/ui/ui';

type Sel = { start: number; end: number };

export default function RoomScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <RoomChat key={id} id={Number(id)} />;
}

/** 단톡방 대화. 위로 올리면 이전 기록을 읽고, @로 멤버를 부르고, 봇 글에 답장할 수 있다. */
function RoomChat({ id }: { id: number }) {
  const c = useTheme();
  const r = useRoom(id);
  const info = useBotInfo();
  const [draft, setDraft] = useState('');
  const [sel, setSel] = useState<Sel>({ start: 0, end: 0 });
  const [forced, setForced] = useState<Sel | undefined>();
  const [replyTo, setReplyTo] = useState<RoomMessage | null>(null);
  const input = useRef<TextInputInstance>(null);

  const members = useMemo(() => (r.room?.botIds ?? []).map(info.get), [r.room, info]);
  const bySeq = useMemo(() => new Map(r.messages.map((m) => [m.seq, m])), [r.messages]);
  const rows = useMemo(() => [...r.messages].reverse(), [r.messages]);
  const speaker = useCallback((m: RoomMessage) => (m.role === 'user' ? '나' : m.role === 'bot' ? info.get(m.botId ?? '').name : '안내'), [info]);
  const answering = answeringNames(r.answering, (b) => info.get(b).name);

  const cursor = Math.min(sel.end, draft.length);
  const q = sel.start === sel.end ? mentionQuery(draft, cursor) : null;
  const candidates = q ? mentionCandidates(members, q.query) : [];

  function pick(mention: string) {
    if (!q) return;
    const next = insertMention(draft, q.start, cursor, mention, members);
    setDraft(next.text);
    setSel({ start: next.cursor, end: next.cursor });
    setForced({ start: next.cursor, end: next.cursor });
    // 웹에서는 후보를 누르면 입력창 포커스가 빠지므로 되돌린다.
    input.current?.focus();
  }

  async function send() {
    const body = draft.trim();
    if (!body || r.sending) return;
    // 실패하면 입력과 답장 대상을 그대로 두고 오류만 보인다.
    if (await r.send(body, replyTo?.seq)) {
      setDraft('');
      setReplyTo(null);
    }
  }

  const reply = useCallback((m: RoomMessage) => {
    setReplyTo(m);
    input.current?.focus();
  }, []);
  const quoteOf = (m: RoomMessage, older: RoomMessage | undefined): string | null => {
    // 봇 답은 늘 어떤 글에 답하므로, 바로 위 글에 답할 때는 인용을 생략한다. 내 답장은 늘 인용한다.
    if (m.replyTo === null || m.role === 'system' || (m.role === 'bot' && older?.seq === m.replyTo)) return null;
    const t = bySeq.get(m.replyTo);
    return t ? `${speaker(t)}: ${t.text.replace(/\s+/g, ' ')}` : '이전 메시지에 답장';
  };

  const room = r.room;
  const off = !draft.trim() || r.sending;
  // 답하는 봇이 있으면 머리줄에 "리서처 답하는 중…", 없으면 멤버 수
  const subtitle = answering.length ? `${answering.join(', ')} 답하는 중…` : room ? `봇 ${room.botIds.length}명` : '';

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader
        title={room?.name ?? '단톡방'}
        subtitle={{ text: subtitle, accent: answering.length > 0 }}
        right={
          room ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="방 설정"
              onPress={() => router.push({ pathname: '/rooms/[id]/settings', params: { id: String(id) } })}
              hitSlop={8}
              style={({ pressed }) => ({ minHeight: 44, minWidth: 44, justifyContent: 'center', paddingHorizontal: space.sm, opacity: pressed ? 0.6 : 1 })}
            >
              <Text style={[text.small, { color: c.muted }]}>설정</Text>
            </Pressable>
          ) : null
        }
      />
      {r.status === 'missing' ? (
        <View style={{ padding: space.lg, gap: space.md, alignItems: 'flex-start' }}>
          <Text style={[text.body, { color: c.muted }]}>없는 방이에요. 이미 지워졌을 수 있어요.</Text>
          <Button label="처음으로" variant="outline" onPress={() => router.dismissTo('/')} />
        </View>
      ) : r.status === 'failed' && !r.messages.length ? (
        <View style={{ paddingHorizontal: space.lg }}>
          <LoadFailed message="대화를 불러오지 못했어요." onRetry={() => void r.reload()} />
        </View>
      ) : r.status === 'loading' ? (
        <ActivityIndicator color={c.accent} style={{ padding: space.xl }} />
      ) : (
        <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
          <FlatList
            inverted
            data={rows}
            keyExtractor={(m) => String(m.seq)}
            contentContainerStyle={{ padding: space.lg, gap: space.md, flexGrow: 1 }}
            onEndReached={() => void r.loadOlder()}
            onEndReachedThreshold={0.3}
            keyboardShouldPersistTaps="handled"
            ListFooterComponent={r.older ? <ActivityIndicator color={c.accent} /> : undefined}
            ListEmptyComponent={
              <Text style={[text.small, { color: c.muted, textAlign: 'center', paddingTop: space.xl }]}>
                @이름으로 부르면 그 봇이 답해요. 부르지 않으면 알맞은 봇이 답해요.
              </Text>
            }
            renderItem={({ item, index }) => {
              // 앞 글과 같은 봇이 이어 말하면 얼굴·이름을 생략한다.
              const older = rows[index + 1];
              const showHead = item.role === 'bot' && !(older?.role === 'bot' && older.botId === item.botId);
              const bot = item.botId ? info.get(item.botId) : undefined;
              return <RoomBubble message={item} showHead={showHead} bot={bot} quote={quoteOf(item, older)} members={members} onReply={reply} />;
            }}
          />
          <View style={{ borderTopWidth: 1, borderTopColor: c.line, backgroundColor: c.bg }}>
            {candidates.length ? (
              <ScrollView keyboardShouldPersistTaps="always" style={{ maxHeight: 220, borderBottomWidth: 1, borderBottomColor: c.line }}>
                {candidates.map((m) => (
                  <Pressable
                    key={m.id}
                    accessibilityRole="button"
                    accessibilityLabel={m.mention === m.name ? `${m.name} 부르기` : `${m.name} @${m.id} 부르기`}
                    onPress={() => pick(m.mention)}
                    style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 48, paddingHorizontal: space.lg, opacity: pressed ? 0.6 : 1 })}
                  >
                    <Avatar name={m.name} color={m.color} size={28} />
                    <View style={{ flexShrink: 1 }}>
                      <Text style={[text.body, { color: c.ink }]} numberOfLines={1}>
                        {m.name}
                        {m.title ? <Text style={[text.small, { color: c.muted }]}>{`  ${m.title}`}</Text> : null}
                      </Text>
                      {m.mention !== m.name ? <Text style={[text.small, { color: c.muted }]}>{`@${m.id}`}</Text> : null}
                    </View>
                  </Pressable>
                ))}
              </ScrollView>
            ) : null}
            {replyTo ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingLeft: space.lg, paddingRight: space.sm, paddingTop: space.sm }}>
                <View style={{ flex: 1, borderLeftWidth: 2, borderLeftColor: c.accent, paddingLeft: space.sm }}>
                  <Text style={[text.small, { color: c.accent, fontWeight: '600' }]}>{`${speaker(replyTo)}에게 답장`}</Text>
                  <Text style={[text.small, { color: c.muted }]} numberOfLines={1}>
                    {replyTo.text.replace(/\s+/g, ' ')}
                  </Text>
                </View>
                <Pressable accessibilityRole="button" accessibilityLabel="답장 취소" onPress={() => setReplyTo(null)} hitSlop={8} style={{ minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' }}>
                  <Text style={[text.small, { color: c.muted }]}>취소</Text>
                </Pressable>
              </View>
            ) : null}
            {r.sendError ? (
              <View style={{ paddingHorizontal: space.lg, paddingTop: space.sm }}>
                <ErrorText message={r.sendError} />
              </View>
            ) : null}
            <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: space.sm, padding: space.md }}>
              <TextInput
                ref={input}
                value={draft}
                // 웹은 붙여 넣기처럼 키 없이 글이 바뀌면 선택 이벤트가 안 온다. 끝 커서는 새 끝으로 옮겨 둔다.
                onChangeText={(t) => {
                  if (sel.end >= draft.length) setSel({ start: t.length, end: t.length });
                  setDraft(t);
                }}
                selection={forced}
                onSelectionChange={(e) => {
                  setSel(e.nativeEvent.selection);
                  setForced(undefined);
                }}
                placeholder="메시지 보내기 (@로 부르기)"
                placeholderTextColor={c.muted}
                multiline
                accessibilityLabel="메시지 입력"
                style={[text.body, { flex: 1, maxHeight: 140, minHeight: 44, borderRadius: radius.control, borderWidth: 1, borderColor: c.line, backgroundColor: c.surface, color: c.ink, paddingHorizontal: space.md, paddingVertical: space.sm + 2 }]}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="보내기"
                accessibilityState={{ disabled: off, busy: r.sending }}
                onPress={send}
                disabled={off}
                style={({ pressed }) => ({ height: 44, paddingHorizontal: space.lg, borderRadius: radius.control, backgroundColor: c.accent, justifyContent: 'center', opacity: off ? 0.4 : pressed ? 0.75 : 1 })}
              >
                <Text style={[text.heading, { color: c.onAccent }]}>보내기</Text>
              </Pressable>
            </View>
          </View>
        </KeyboardAvoidingView>
      )}
    </SafeAreaView>
  );
}
