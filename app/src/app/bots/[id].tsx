import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { cloneName, cloneNotice, draftFromBot, validateCloneName } from '@/features/bots/form';
import { type Bot, useBotForm } from '@/features/bots/hooks';
import { BotForm } from '@/features/bots/parts';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Button, LoadFailed, ScreenHeader, SectionTitle, TextField } from '@/shared/ui/ui';

/** 봇 설정(bots/x): 이름·역할·설명·지침·모델·도구 단계를 고치고, 새 이름으로 복제한다. 복제하면 새 봇의 이 화면으로 바뀐다(?cloned=예약 수). */
export default function BotSettings() {
  const c = useTheme();
  const { id, cloned } = useLocalSearchParams<{ id: string; cloned?: string }>();
  const form = useBotForm(id);
  const [notice, setNotice] = useState<string | null>(null);
  const [clonedNotice, setClonedNotice] = useState(cloned !== undefined ? cloneNotice(Number(cloned) || 0) : null);
  const bot = form.bot;

  async function save(input: Parameters<typeof form.save>[0]) {
    const r = await form.save(input);
    if (r) setNotice(r.sent ? '저장했어요.' : '바뀐 것이 없어요.');
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title={bot ? `${bot.name} 설정` : '봇 설정'} />
      {bot && form.options ? (
        <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
          <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.lg, paddingBottom: space.xxl }} keyboardShouldPersistTaps="handled">
            {clonedNotice ? (
              <Text accessibilityRole="alert" style={[text.small, { color: c.accent, fontWeight: '600' }]}>
                {clonedNotice}
              </Text>
            ) : null}
            <BotForm
              key={bot.id}
              initial={draftFromBot(bot)}
              options={form.options}
              editing
              submitLabel="저장"
              saving={form.saving}
              error={form.error}
              notice={notice}
              onChange={() => {
                form.clearError();
                setNotice(null);
                setClonedNotice(null);
              }}
              onSubmit={save}
            />
            <CloneSection bot={bot} form={form} />
          </ScrollView>
        </KeyboardAvoidingView>
      ) : form.failed ? (
        <View style={{ paddingHorizontal: space.lg }}>
          <LoadFailed message="봇 정보를 불러오지 못했어요." onRetry={form.reload} />
        </View>
      ) : form.missing ? (
        <Text style={[text.body, { color: c.muted, padding: space.lg }]}>없는 봇이에요. 이미 지워졌을 수 있어요.</Text>
      ) : (
        <ActivityIndicator color={c.accent} style={{ padding: space.xl }} />
      )}
    </SafeAreaView>
  );
}

/** 복제: 버튼을 누르면 새 이름 칸이 열린다(처음 값 "<이름> 사본"). 복제하면 새 봇의 설정 화면으로 바꾼다. */
function CloneSection({ bot, form }: { bot: Bot; form: ReturnType<typeof useBotForm> }) {
  const c = useTheme();
  const [name, setName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function clone() {
    if (name === null) return;
    const bad = validateCloneName(name);
    setError(bad);
    if (bad) return;
    const r = await form.clone(name.trim());
    if (r) router.replace({ pathname: '/bots/[id]', params: { id: r.bot.id, cloned: String(r.routinesCopied) } });
  }

  return (
    <View style={{ gap: space.md }}>
      <SectionTitle title="복제" />
      <Text style={[text.small, { color: c.muted }]}>
        역할, 설명, 지침, 모델, 도구 단계를 그대로 복사해 새 봇을 만들어요. 예약은 꺼진 채로 옮기고, 대화와 기억은 옮기지 않아요.
      </Text>
      {name === null ? (
        <Button
          label="이 봇 복제하기"
          variant="outline"
          onPress={() => {
            form.clearCloneError();
            setName(cloneName(bot.name));
          }}
        />
      ) : (
        <>
          <TextField
            label="새 봇 이름"
            value={name}
            onChangeText={(v) => {
              setName(v);
              setError(null);
              form.clearCloneError();
            }}
            error={error ?? form.cloneError}
          />
          <View style={{ flexDirection: 'row', gap: space.sm }}>
            <View style={{ flex: 1 }}>
              <Button label="취소" variant="outline" onPress={() => setName(null)} />
            </View>
            <View style={{ flex: 1 }}>
              <Button label="복제" onPress={clone} loading={form.cloning} accessibilityLabel={`${bot.name} 복제`} />
            </View>
          </View>
        </>
      )}
    </View>
  );
}
