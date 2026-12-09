import { useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Notice } from '@/features/bots/parts';
import { useChat } from '@/features/chat/chat';
import { ChoiceChip } from '@/features/routines/parts';
import { draftOf, emptyDraft, LIMITS, type SkillDraft, type SkillErrors, type SkillField, validateSkill } from '@/features/skills/form';
import { useSkill } from '@/features/skills/hooks';
import { formatWhen } from '@/shared/format';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText, goBack, LoadFailed, ScreenHeader, TextField } from '@/shared/ui/ui';

/**
 * 스킬 보기·고치기(skills/3)와 새 스킬(skills/new, 봇 화면에서 오면 ?botId=x로 그 봇을 켜 둔다).
 * 이름·설명·방법과 켤 봇을 한 화면에서 고친다. 저장하거나 지우면 앞 화면으로 돌아간다.
 */
export default function SkillScreen() {
  const c = useTheme();
  const params = useLocalSearchParams<{ id: string; botId?: string }>();
  const id = params.id === 'new' ? null : Number(params.id);
  const s = useSkill(id);
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title={id === null ? '새 스킬' : (s.skill?.name ?? '스킬')} />
      {s.failed ? (
        <View style={{ paddingHorizontal: space.lg }}>
          <LoadFailed message="스킬을 불러오지 못했어요." onRetry={s.reload} />
        </View>
      ) : s.missing ? (
        <Text style={[text.body, { color: c.muted, padding: space.lg }]}>없는 스킬이에요. 이미 지워졌을 수 있어요.</Text>
      ) : s.loading ? (
        <ActivityIndicator color={c.accent} style={{ padding: space.xl }} />
      ) : (
        <Form key={s.skill?.id ?? 'new'} s={s} botId={params.botId} />
      )}
    </SafeAreaView>
  );
}

function Form({ s, botId }: { s: ReturnType<typeof useSkill>; botId?: string }) {
  const c = useTheme();
  const base = s.skill;
  const { bots, reloadBots } = useChat();
  const [d, setD] = useState<SkillDraft>(() => (base ? draftOf(base) : emptyDraft(botId)));
  const [errors, setErrors] = useState<SkillErrors>({});
  const [unchanged, setUnchanged] = useState(false);
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    if (bots === null) void reloadBots();
  }, [bots, reloadBots]);

  /** 칸을 고치면 그 칸 오류와 서버 오류·안내를 지운다. */
  const set = (field: SkillField, patch: Partial<SkillDraft>) => {
    setD((x) => ({ ...x, ...patch }));
    setErrors(({ [field]: _, ...rest }) => rest);
    s.clearError();
    setUnchanged(false);
  };
  const fieldError = (f: SkillField) => errors[f] ?? (s.error?.field === f ? s.error.text : null);
  const toggleBot = (id: string) => set('bots', { botIds: d.botIds.includes(id) ? d.botIds.filter((x) => x !== id) : [...d.botIds, id] });

  async function save() {
    const v = validateSkill(d);
    setErrors(v.ok ? {} : v.errors);
    if (!v.ok) return;
    const r = await s.save(v.input);
    if (r === 'same') setUnchanged(true);
    if (r === 'saved') goBack('/skills');
  }

  async function remove() {
    if (await s.remove()) goBack('/skills');
  }

  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.lg, paddingBottom: space.xxl }} keyboardShouldPersistTaps="handled">
        <Text style={[text.small, { color: c.muted }]}>
          {base
            ? `${formatWhen(base.updatedAt, Date.now())}에 고쳤어요.`
            : '되풀이하는 일을 어떻게 할지 적어 두는 방법이에요. 켠 봇은 일이 설명과 맞으면 이 방법대로 해요.'}
        </Text>
        <TextField
          label={`이름 (${LIMITS.name}자까지)`}
          value={d.name}
          onChangeText={(name) => set('name', { name })}
          placeholder="예: 주간 보고서 정리"
          error={fieldError('name')}
        />
        <TextField
          label={`언제 쓰나요 (${LIMITS.description}자까지)`}
          value={d.description}
          onChangeText={(description) => set('description', { description })}
          placeholder="예: 한 주 동안 한 일을 보고서로 묶어 달라고 할 때"
          multiline
          style={{ minHeight: 72, paddingTop: space.md, textAlignVertical: 'top' }}
          error={fieldError('description')}
        />
        <TextField
          label={`방법 (${LIMITS.body}자까지)`}
          value={d.body}
          onChangeText={(body) => set('body', { body })}
          placeholder={'예:\n1. 이번 주 대화와 할 일을 훑어본다.\n2. 한 일, 남은 일, 막힌 점으로 나눈다.\n3. 다섯 줄 안으로 정리한다.'}
          multiline
          style={{ minHeight: 280, paddingTop: space.md, textAlignVertical: 'top' }}
          error={fieldError('body')}
        />
        <View style={{ gap: space.xs }}>
          <Text style={[text.small, { color: c.muted }]}>켤 봇</Text>
          {bots ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
              {bots.map((b) => (
                <ChoiceChip
                  key={b.id}
                  label={b.name}
                  a11y={`${b.name}에게 켜기`}
                  selected={d.botIds.includes(b.id)}
                  onPress={() => toggleBot(b.id)}
                />
              ))}
            </View>
          ) : (
            <ActivityIndicator color={c.accent} style={{ alignSelf: 'flex-start' }} />
          )}
          <Text style={[text.small, { color: c.muted }]}>
            {d.botIds.length ? '고른 봇만 이 방법을 써요.' : '아무 봇에게도 켜지 않으면 저장만 해 두고 쓰지 않아요.'}
          </Text>
          <ErrorText message={fieldError('bots')} />
        </View>
        <ErrorText message={s.error && !s.error.field ? s.error.text : null} />
        <Button label={base ? '저장' : '만들기'} onPress={save} loading={s.busy === 'save'} />
        <Notice message={unchanged ? '바뀐 것이 없어요.' : null} />
        {base ? (
          <View style={{ paddingTop: space.xl, gap: space.sm }}>
            {confirming ? (
              <>
                <Text style={[text.small, { color: c.ink }]}>이 스킬을 지울까요? 켠 봇들도 더는 이 방법을 쓰지 않고, 되돌릴 수 없어요.</Text>
                <Button label="지우기" variant="danger" onPress={remove} loading={s.busy === 'remove'} />
                <ErrorText message={s.removeError} />
                <Button label="그만두기" variant="outline" onPress={() => setConfirming(false)} />
              </>
            ) : (
              <Button label="스킬 지우기" variant="outline" onPress={() => setConfirming(true)} />
            )}
          </View>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
