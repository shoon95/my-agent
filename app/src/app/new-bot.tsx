import { router } from 'expo-router';
import { useState } from 'react';
import { KeyboardAvoidingView, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LIMITS, newBotInput } from '@/features/bots/form';
import { useCreateBot } from '@/features/bots/hooks';
import { OptionRow } from '@/features/bots/parts';
import { TEMPLATES } from '@/features/bots/templates';
import { PrDigestPanel } from '@/features/github/parts';
import { AVATAR_COLORS, space, text, useTheme } from '@/shared/ui/theme';
import { Avatar, Button, ErrorText, ScreenHeader, TextField } from '@/shared/ui/ui';

/**
 * 새 봇: 이름과 맡길 일(템플릿) 하나만 받는다. 역할·설명·지침·도구·모델은 고른 템플릿 그대로 쓰고, 나중에 설정에서 고친다.
 * 만들면 그 봇과의 대화로 바뀐다(뒤로 가면 홈).
 * PR 정리는 서버가 봇·예약을 함께 만드는 템플릿이라 이름을 받지 않고, 만들기 전 할 일과 만들기를 따로 보인다(PrDigestPanel).
 */
export default function NewBot() {
  const c = useTheme();
  const n = useCreateBot();
  const [template, setTemplate] = useState(TEMPLATES[0]);
  const [pr, setPr] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const clear = () => {
    setError(null);
    n.clearError();
  };

  async function create() {
    const v = newBotInput(template, name);
    if (!v.ok) return setError(v.error);
    const bot = await n.create(v.input);
    if (bot) router.replace({ pathname: '/bot/[id]', params: { id: bot.id } });
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title="새 봇 만들기" />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.lg, paddingBottom: space.xxl }} keyboardShouldPersistTaps="handled">
          <View style={{ alignItems: 'center', paddingVertical: space.md }}>
            {/* 만들기 전에는 id가 없어 봇 색을 정할 수 없으니 회색으로 보인다. */}
            <Avatar name={pr ? 'PR 정리' : name.trim() || template.name} color={AVATAR_COLORS[AVATAR_COLORS.length - 1]} size={72} />
          </View>
          {pr ? null : (
            <TextField
            label={`이름 (${LIMITS.name}자까지, 비우면 "${template.name}")`}
            value={name}
            onChangeText={(v) => {
              setName(v);
              clear();
            }}
            placeholder={template.name}
            error={error ?? (n.error?.field === 'name' ? n.error.text : null)}
            />
          )}
          <View style={{ gap: space.sm }}>
            <Text accessibilityRole="header" style={[text.heading, { color: c.ink }]}>
              무슨 일을 맡길까요
            </Text>
            {TEMPLATES.map((t) => (
              <OptionRow
                key={t.key}
                label={t.label}
                summary={t.summary}
                selected={!pr && t.key === template.key}
                onPress={() => {
                  setTemplate(t);
                  setPr(false);
                  clear();
                }}
              />
            ))}
            <OptionRow label="PR 정리" summary="등록한 GitHub 저장소의 PR을 읽고 확인할 곳과 승인할 곳만 알려 줘요." selected={pr} onPress={() => (setPr(true), clear())} />
          </View>
          {pr ? (
            <PrDigestPanel />
          ) : (
            <>
              <ErrorText message={n.error && n.error.field !== 'name' ? n.error.text : null} />
              <Text style={[text.small, { color: c.muted }]}>만들면 바로 대화가 열리고, 봇이 필요한 걸 물어요.</Text>
              <Button label="만들기" onPress={create} loading={n.creating} />
            </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
