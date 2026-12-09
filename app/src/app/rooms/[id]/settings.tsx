import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { MAX_MEMBERS, MAX_NAME, membersNotice, renameRoom, toggleMember, withMembers, withoutMember } from '@/features/rooms/form';
import { useBotInfo, useRoomSettings } from '@/features/rooms/hooks';
import { MemberPicker } from '@/features/rooms/parts';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Avatar, Button, ErrorText, LoadFailed, ScreenHeader, SectionTitle, TextField } from '@/shared/ui/ui';

export default function RoomSettingsScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <RoomSettings key={id} id={Number(id)} />;
}

/**
 * 방 설정: 이름 고치기, 멤버 빼기·추가, 방 지우기.
 * 멤버는 누를 때마다 바로 저장한다(따로 저장 버튼이 없어 고친 것을 잃지 않는다). 빼도 다시 넣을 수 있다.
 */
function RoomSettings({ id }: { id: number }) {
  const c = useTheme();
  const s = useRoomSettings(id);
  const info = useBotInfo();
  // null이면 서버 이름을 그대로 보인다. 고치기 시작하면 입력한 글을 둔다.
  const [draft, setDraft] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | undefined>();
  const [adding, setAdding] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [confirming, setConfirming] = useState(false);
  const room = s.room;

  if (!room) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
        <ScreenHeader title="방 설정" />
        <View style={{ paddingHorizontal: space.lg }}>
          {s.failed ? (
            <LoadFailed message="방을 불러오지 못했어요." onRetry={s.reload} />
          ) : s.loading ? (
            <ActivityIndicator color={c.accent} style={{ padding: space.xl }} />
          ) : (
            <View style={{ paddingVertical: space.xl, gap: space.md, alignItems: 'flex-start' }}>
              <Text style={[text.body, { color: c.muted }]}>없는 방이에요. 이미 지워졌을 수 있어요.</Text>
              <Button label="처음으로" variant="outline" onPress={() => router.dismissTo('/')} />
            </View>
          )}
        </View>
      </SafeAreaView>
    );
  }

  const name = draft ?? room.name;
  const count = room.botIds.length;
  const one = count <= 1;
  const full = count >= MAX_MEMBERS;
  const candidates = info.all.filter((b) => !room.botIds.includes(b.id));

  const saveName = async () => {
    const v = renameRoom(name, room.name);
    setNameError(v.ok ? undefined : v.error);
    if (!v.ok) return;
    if (v.name === null) return setDraft(null);
    if (await s.save('name', { name: v.name })) setDraft(null);
  };

  const removeMember = async (botId: string) => {
    const v = withoutMember(room.botIds, botId);
    if (v.ok && v.botIds) await s.save('members', { botIds: v.botIds });
  };

  function toggleAdding(open: boolean) {
    setAdding(open);
    setPicked([]);
    s.clearError('members');
  }

  const addPicked = async () => {
    const botIds = withMembers(room.botIds, picked);
    if (!botIds) return toggleAdding(false);
    if (await s.save('members', { botIds })) toggleAdding(false);
  };

  function toggleConfirm(open: boolean) {
    setConfirming(open);
    s.clearError('remove');
  }

  async function removeRoom() {
    // 대화 화면과 그 아래 화면을 걷어 내고 첫 화면으로 간다(뒤로 가기로 지운 방에 돌아가지 않게).
    if (await s.remove()) router.dismissTo('/');
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title="방 설정" subtitle={{ text: room.name }} />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: space.xxl, gap: space.sm }} keyboardShouldPersistTaps="handled">
          <View style={{ paddingTop: space.lg, gap: space.sm }}>
            <TextField
              label="방 이름"
              value={name}
              onChangeText={(v) => {
                setDraft(v);
                setNameError(undefined);
                s.clearError('name');
              }}
              maxLength={MAX_NAME}
              returnKeyType="done"
              onSubmitEditing={() => void saveName()}
              error={nameError ?? s.errors.name}
            />
            <Button label="이름 저장" variant="outline" onPress={() => void saveName()} loading={s.busy === 'name'} disabled={name.trim() === room.name} />
          </View>

          <SectionTitle title="멤버" count={count} />
          <Text accessibilityLiveRegion="polite" style={[text.small, { color: one || full ? c.ink : c.muted }]}>
            {membersNotice(count)}
          </Text>
          {room.botIds.map((botId) => {
            const b = info.get(botId);
            return (
              <View key={botId} style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56, paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: c.line }}>
                <Avatar name={b.name} color={b.color} size={36} />
                <Text style={{ flex: 1 }} numberOfLines={2}>
                  <Text style={[text.body, { color: c.ink }]}>{b.name}</Text>
                  {b.title ? <Text style={[text.small, { color: c.muted }]}>{`\n${b.title}`}</Text> : null}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${b.name} 빼기`}
                  accessibilityHint={one ? '봇이 한 명뿐이라 뺄 수 없어요' : undefined}
                  accessibilityState={{ disabled: one || !!s.busy }}
                  onPress={one || s.busy ? undefined : () => void removeMember(botId)}
                  hitSlop={8}
                  style={({ pressed }) => ({ minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.sm, opacity: one ? 0.4 : pressed ? 0.6 : 1 })}
                >
                  <Text style={[text.small, { color: c.muted }]}>빼기</Text>
                </Pressable>
              </View>
            );
          })}
          <ErrorText message={s.errors.members ?? null} />
          {adding ? (
            <View style={{ gap: space.sm, paddingTop: space.sm }}>
              <Text style={[text.body, { color: c.ink }]}>{`넣을 봇을 골라 주세요. ${MAX_MEMBERS - count}명 더 넣을 수 있어요.`}</Text>
              <MemberPicker bots={candidates} selected={picked} max={MAX_MEMBERS - count} onToggle={(botId) => setPicked((p) => toggleMember(p, botId, MAX_MEMBERS - count))} />
              <Button label={picked.length ? `넣기 (${picked.length}명)` : '넣기'} disabled={!picked.length} loading={s.busy === 'members'} onPress={() => void addPicked()} />
              <Button label="그만두기" variant="outline" onPress={() => toggleAdding(false)} />
            </View>
          ) : info.ready && !candidates.length && !full ? (
            <Text style={[text.small, { color: c.muted }]}>내 봇이 모두 이 방에 있어요.</Text>
          ) : (
            <View style={{ paddingTop: space.sm }}>
              <Button label="봇 추가" variant="outline" disabled={full || !info.ready} onPress={() => toggleAdding(true)} />
            </View>
          )}

          <SectionTitle title="방 지우기" />
          {confirming ? (
            <View style={{ gap: space.sm }}>
              <Text style={[text.small, { color: c.ink }]}>이 방을 지울까요? 방의 대화 기록도 함께 지워지고 되돌릴 수 없어요. 봇은 지워지지 않아요.</Text>
              <Button label="지우기" variant="danger" onPress={() => void removeRoom()} loading={s.busy === 'remove'} />
              <ErrorText message={s.errors.remove ?? null} />
              <Button label="그만두기" variant="outline" onPress={() => toggleConfirm(false)} />
            </View>
          ) : (
            <Button label="방 지우기" variant="outline" onPress={() => toggleConfirm(true)} />
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
