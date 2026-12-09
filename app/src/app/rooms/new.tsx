import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { defaultRoomName, MAX_MEMBERS, MAX_NAME, MIN_NEW_MEMBERS, pickedText, toggleMember, validateRoom } from '@/features/rooms/form';
import { useBotInfo, useCreateRoom } from '@/features/rooms/hooks';
import { MemberPicker } from '@/features/rooms/parts';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText, ScreenHeader, TextField } from '@/shared/ui/ui';

/** 새 단톡방: 1단계 봇 고르기(2~8명), 2단계 이름(비우면 고른 봇 이름을 이은 기본 이름). 만들면 그 방을 연다. */
export default function NewRoom() {
  const c = useTheme();
  const info = useBotInfo();
  const { create, saving, error } = useCreateRoom();
  const [step, setStep] = useState<1 | 2>(1);
  const [picked, setPicked] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | undefined>();
  const fallback = defaultRoomName(picked.map((id) => info.get(id).name));

  async function submit(useDefault: boolean) {
    const v = validateRoom({ name: useDefault ? '' : name, botIds: picked }, { min: MIN_NEW_MEMBERS, fallback });
    setNameError(v.ok ? undefined : v.errors.name);
    if (!v.ok) return;
    const room = await create(v.input);
    if (room) router.replace({ pathname: '/rooms/[id]', params: { id: String(room.id) } });
  }

  if (step === 1) {
    const enough = picked.length >= MIN_NEW_MEMBERS;
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
        <ScreenHeader title="새 단톡방" />
        <ScrollView contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: space.xl, gap: space.sm }}>
          <Text style={[text.body, { color: c.ink, paddingTop: space.lg }]}>함께 이야기할 봇을 골라 주세요.</Text>
          <Text accessibilityLiveRegion="polite" style={[text.small, { color: enough ? c.muted : c.ink }]}>
            {pickedText(picked.length, MIN_NEW_MEMBERS)}
          </Text>
          {info.ready ? (
            <MemberPicker bots={info.all} selected={picked} max={MAX_MEMBERS} onToggle={(id) => setPicked((p) => toggleMember(p, id))} />
          ) : (
            <ActivityIndicator color={c.accent} style={{ padding: space.xl }} />
          )}
        </ScrollView>
        <View style={{ padding: space.lg, borderTopWidth: 1, borderTopColor: c.line }}>
          <Button label={enough ? `다음 (${picked.length}명)` : '다음'} disabled={!enough} onPress={() => setStep(2)} />
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title="방 이름" onBack={() => setStep(1)} />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.lg }} keyboardShouldPersistTaps="handled">
          <TextField
            label="방 이름 (선택)"
            value={name}
            onChangeText={(v) => {
              setName(v);
              setNameError(undefined);
            }}
            placeholder={fallback}
            maxLength={MAX_NAME}
            autoFocus
            returnKeyType="done"
            onSubmitEditing={() => void submit(false)}
            error={nameError}
          />
          <Text style={[text.small, { color: c.muted }]}>비워 두면 &quot;{fallback}&quot;(으)로 만들어요. 이름은 나중에 방 설정에서 바꿀 수 있어요.</Text>
          <ErrorText message={error} />
          <View style={{ gap: space.sm }}>
            <Button label="만들기" onPress={() => void submit(false)} loading={saving} />
            <Button label="건너뛰기" variant="outline" disabled={saving} onPress={() => void submit(true)} />
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
