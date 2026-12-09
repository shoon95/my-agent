import { router } from 'expo-router';
import { memo, useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Avatar, Button, botColor } from '@/shared/ui/ui';
import { usePendingApprovalCount } from '@/features/approvals/hooks';
import { useAuth } from '@/features/auth/auth';
import { useChat, useThreads } from '@/features/chat/chat';
import { isBusy, lastMessage } from '@/features/chat/state';
import { useBotInfo, useRooms } from '@/features/rooms/hooks';
import { RoomRow } from '@/features/rooms/parts';
import { memberSummary, previewText } from '@/features/rooms/state';
import { radius, space, text, useTheme } from '@/shared/ui/theme';

/** 첫 화면: 봇 목록과 단톡방. 봇마다 마지막 메시지와 답하는 중인지를 보여 주고, 누르면 그 봇과의 대화로 간다. 봇 목록 아래에서 새 봇을 만든다. */
export default function Home() {
  const c = useTheme();
  const { user, avatarColor, signOut } = useAuth();
  const { bots, reloadBots } = useChat();
  const [failed, setFailed] = useState(false);
  const threads = useThreads(bots?.map((b) => b.id) ?? []);
  const pending = usePendingApprovalCount();

  const refresh = useCallback(() => {
    setFailed(false);
    void reloadBots().then((ok) => setFailed(!ok));
  }, [reloadBots]);
  // 온보딩이나 다른 기기에서 바꾼 이름이 보이도록 화면을 열 때 다시 읽는다.
  useEffect(refresh, [refresh]);

  const open = useCallback((id: string) => router.push({ pathname: '/bot/[id]', params: { id } }), []);

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingHorizontal: space.lg,
          paddingVertical: space.md,
          borderBottomWidth: 1,
          borderBottomColor: c.line,
        }}
      >
        <Text style={[text.title, { color: c.ink }]}>{user?.name ? `${user.name}님의 봇` : '나의 봇'}</Text>
        <Pressable accessibilityRole="button" onPress={signOut} hitSlop={12} style={{ padding: space.sm }}>
          <Text style={[text.small, { color: c.muted }]}>로그아웃</Text>
        </Pressable>
      </View>
      <View
        accessibilityRole="toolbar"
        style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: c.line }}
      >
        <NavChip label="할 일" onPress={() => router.push('/tasks')} />
        <NavChip label="승인" count={pending} onPress={() => router.push('/approvals')} />
        <NavChip label="예약" onPress={() => router.push('/routines')} />
        <NavChip label="스킬" onPress={() => router.push('/skills')} />
        <NavChip label="연결" onPress={() => router.push('/connections')} />
        <NavChip label="개발" onPress={() => router.push('/dev')} />
        <NavChip label="사용량" onPress={() => router.push('/usage')} />
        <NavChip label="기억" onPress={() => router.push('/memory')} />
        <NavChip label="계정" onPress={() => router.push('/account')} />
      </View>
      <FlatList
        data={bots ?? []}
        keyExtractor={(b) => b.id}
        extraData={threads}
        ListFooterComponent={
          bots ? (
            <>
              <View style={{ padding: space.lg }}>
                <Button label="새 봇 만들기" variant="outline" onPress={() => router.push('/new-bot')} />
              </View>
              <Rooms />
            </>
          ) : undefined
        }
        ListEmptyComponent={
          failed ? (
            <View style={{ gap: space.md, padding: space.lg, alignItems: 'flex-start' }}>
              <Text style={[text.body, { color: c.muted }]}>봇 목록을 불러오지 못했어요.</Text>
              <Button label="다시 불러오기" variant="outline" onPress={refresh} />
            </View>
          ) : (
            <ActivityIndicator color={c.accent} style={{ padding: space.xl }} />
          )
        }
        renderItem={({ item }) => {
          const thread = threads[item.id];
          const last = lastMessage(thread);
          return (
            <BotRow
              id={item.id}
              name={item.name}
              title={item.title}
              color={botColor(item.id, avatarColor)}
              preview={last ? `${last.role === 'user' ? '나: ' : ''}${last.text}` : item.description}
              busy={isBusy(thread)}
              onOpen={open}
            />
          );
        }}
      />
    </SafeAreaView>
  );
}

const BotRow = memo(function BotRow(props: {
  id: string;
  name: string;
  title: string;
  color: string;
  preview: string;
  busy: boolean;
  onOpen: (id: string) => void;
}) {
  const c = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${props.name}와 대화${props.busy ? ', 답하는 중' : ''}`}
      onPress={() => props.onOpen(props.id)}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.md,
        paddingHorizontal: space.lg,
        paddingVertical: space.md,
        borderBottomWidth: 1,
        borderBottomColor: c.line,
        opacity: pressed ? 0.7 : 1,
      })}
    >
      <Avatar name={props.name} color={props.color} size={44} />
      <View style={{ flex: 1, gap: space.xs }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: space.sm }}>
          <Text style={{ flexShrink: 1 }} numberOfLines={1}>
            <Text style={[text.heading, { color: c.ink }]}>{props.name}</Text>
            <Text style={[text.small, { color: c.muted }]}> {props.title}</Text>
          </Text>
          {props.busy ? <Text style={[text.small, { color: c.accent }]}>답하는 중</Text> : null}
        </View>
        <Text style={[text.small, { color: c.muted }]} numberOfLines={1}>
          {props.preview}
        </Text>
      </View>
    </Pressable>
  );
});

/** 봇 목록 아래의 단톡방 묶음: 방마다 이름·멤버·마지막 메시지, "새 단톡방" 진입점 */
function Rooms() {
  const c = useTheme();
  const { rooms, failed, reload } = useRooms();
  const info = useBotInfo();
  const open = useCallback((id: number) => router.push({ pathname: '/rooms/[id]', params: { id: String(id) } }), []);
  return (
    <View style={{ paddingTop: space.lg }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: space.lg }}>
        <Text accessibilityRole="header" style={[text.heading, { color: c.ink }]}>단톡방</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="새 단톡방 만들기" onPress={() => router.push('/rooms/new')} hitSlop={8} style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', paddingHorizontal: space.sm, opacity: pressed ? 0.6 : 1 })}>
          <Text style={[text.small, { color: c.accent, fontWeight: '600' }]}>새 단톡방</Text>
        </Pressable>
      </View>
      {failed && !rooms ? (
        <View style={{ gap: space.sm, paddingHorizontal: space.lg, paddingBottom: space.lg, alignItems: 'flex-start' }}>
          <Text style={[text.small, { color: c.muted }]}>단톡방을 불러오지 못했어요.</Text>
          <Button label="다시 불러오기" variant="outline" onPress={reload} />
        </View>
      ) : rooms?.length === 0 ? (
        <Text style={[text.small, { color: c.muted, paddingHorizontal: space.lg, paddingBottom: space.lg }]}>
          여러 봇을 한 방에 모아 함께 이야기해 보세요.
        </Text>
      ) : null}
      {rooms?.map(({ room, last }) => {
        const members = room.botIds.map(info.get);
        const preview = last ? previewText(last, (id) => info.get(id).name) : '아직 대화가 없어요';
        return <RoomRow key={room.id} id={room.id} name={room.name} members={members} summary={memberSummary(members.map((m) => m.name))} preview={preview} onOpen={open} />;
      })}
    </View>
  );
}

/** 첫 화면 위쪽의 바로 가기. count가 있으면 강조색 배지로 보인다(기다리는 승인 수). */
function NavChip({ label, count = 0, onPress }: { label: string; count?: number; onPress: () => void }) {
  const c = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={count > 0 ? `${label}, 기다리는 요청 ${count}건` : label}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 44,
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.sm,
        paddingHorizontal: space.lg,
        borderRadius: radius.control,
        borderWidth: 1,
        borderColor: count > 0 ? c.accent : c.line,
        backgroundColor: c.surface,
        opacity: pressed ? 0.7 : 1,
      })}
    >
      <Text style={[text.small, { color: c.ink, fontWeight: '600' }]}>{label}</Text>
      {count > 0 ? (
        <View style={{ minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: space.xs + 2, backgroundColor: c.accent, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={[text.small, { color: c.onAccent, fontWeight: '700', fontVariant: ['tabular-nums'] }]}>{count > 99 ? '99+' : count}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}
