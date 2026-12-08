import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { draftFromTemplate } from '@/features/bots/form';
import { useBotForm } from '@/features/bots/hooks';
import { BotForm } from '@/features/bots/parts';
import { type BotTemplate, TEMPLATES } from '@/features/bots/templates';
import { radius, space, text, useTheme } from '@/shared/ui/theme';
import { LoadFailed, ScreenHeader } from '@/shared/ui/ui';

/** 새 봇: 템플릿을 고르면 그 값으로 채운 폼이 열린다. 만들면 그 봇과의 대화로 간다(뒤로 가면 홈). */
export default function NewBot() {
  const c = useTheme();
  const form = useBotForm(null);
  const [template, setTemplate] = useState<BotTemplate | null>(null);

  async function create(input: Parameters<typeof form.save>[0]) {
    const r = await form.save(input);
    if (r) router.replace({ pathname: '/bot/[id]', params: { id: r.bot.id } });
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title={template ? `새 봇 · ${template.label}` : '새 봇 만들기'} />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.lg, paddingBottom: space.xxl }} keyboardShouldPersistTaps="handled">
          {!template ? (
            <>
              <Text style={[text.body, { color: c.muted }]}>무엇을 맡길지 고르면 이름과 지침을 채워 드려요. 만들기 전에 모두 고칠 수 있어요.</Text>
              {TEMPLATES.map((t) => (
                <TemplateCard key={t.key} template={t} onPress={() => setTemplate(t)} />
              ))}
            </>
          ) : (
            <>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="다른 템플릿 고르기. 적은 내용은 지워져요"
                onPress={() => {
                  form.clearError();
                  setTemplate(null);
                }}
                hitSlop={8}
                style={({ pressed }) => ({ alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}
              >
                <Text style={[text.small, { color: c.accent, fontWeight: '600' }]}>다른 템플릿 고르기</Text>
              </Pressable>
              {form.options ? (
                <BotForm
                  key={template.key}
                  initial={draftFromTemplate(template)}
                  options={form.options}
                  editing={false}
                  submitLabel="봇 만들기"
                  saving={form.saving}
                  error={form.error}
                  onChange={form.clearError}
                  onSubmit={create}
                />
              ) : form.failed ? (
                <LoadFailed message="고를 수 있는 도구와 모델을 불러오지 못했어요." onRetry={form.reload} />
              ) : (
                <ActivityIndicator color={c.accent} style={{ padding: space.xl }} />
              )}
            </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function TemplateCard({ template, onPress }: { template: BotTemplate; onPress: () => void }) {
  const c = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${template.label} 템플릿, ${template.summary}`}
      onPress={onPress}
      style={({ pressed }) => ({
        gap: space.xs,
        padding: space.lg,
        borderRadius: radius.card,
        borderWidth: 1,
        borderColor: c.line,
        backgroundColor: c.surface,
        opacity: pressed ? 0.7 : 1,
      })}
    >
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: space.sm }}>
        <Text style={[text.heading, { color: c.ink, flexShrink: 1 }]}>{template.label}</Text>
        <Text style={[text.small, { color: c.accent, fontWeight: '600' }]}>고르기</Text>
      </View>
      <Text style={[text.small, { color: c.muted }]}>{template.summary}</Text>
    </Pressable>
  );
}
