import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useBotNames, useChat } from '@/features/chat/chat';
import { DAY_LABEL, KIND_LABEL, WEEK } from '@/features/routines/format';
import { type DraftErrors, type DraftField, draftFromRoutine, emptyDraft, type RoutineDraft, validateRoutine } from '@/features/routines/form';
import { useRoutineForm } from '@/features/routines/hooks';
import { ChoiceChip, Toggle } from '@/features/routines/parts';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText, goBack, LoadFailed, ScreenHeader, TextField } from '@/shared/ui/ui';

const KINDS: { kind: RoutineDraft['kind']; label: string }[] = [
  { kind: 'once', label: '한 번' },
  { kind: 'daily', label: '매일' },
  { kind: 'weekly', label: '요일마다' },
  { kind: 'interval', label: '간격마다' },
];

/** 예약 만들기(routines/edit?botId=x)·고치기(routines/edit?id=3). 저장하면 앞 화면으로 돌아간다. */
export default function RoutineEdit() {
  const c = useTheme();
  const params = useLocalSearchParams<{ id?: string; botId?: string }>();
  const id = params.id ? Number(params.id) : null;
  const form = useRoutineForm(id);
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title={id === null ? '새 예약' : '예약 고치기'} />
      {form.failed ? (
        <View style={{ paddingHorizontal: space.lg }}>
          <LoadFailed message="예약을 불러오지 못했어요. 이미 지워졌을 수 있어요." onRetry={form.reload} />
        </View>
      ) : form.loading ? (
        <ActivityIndicator color={c.accent} style={{ padding: space.xl }} />
      ) : (
        <Form botId={params.botId ?? 'assistant'} form={form} />
      )}
    </SafeAreaView>
  );
}

function Form({ botId: firstBot, form }: { botId: string; form: ReturnType<typeof useRoutineForm> }) {
  const c = useTheme();
  const base = form.base ?? undefined;
  const { bots } = useChat();
  const botName = useBotNames();
  const [d, setD] = useState<RoutineDraft>(() => (base ? draftFromRoutine(base, Date.now()) : emptyDraft(Date.now())));
  const [botId, setBotId] = useState(base?.botId ?? firstBot);
  const [errors, setErrors] = useState<DraftErrors>({});
  /** 칸을 고치면 그 칸의 오류 문구를 지운다. 일정 종류·단위를 바꾸면 일정 칸 오류를 모두 지운다. */
  const set = (patch: Partial<RoutineDraft>) => {
    setD((x) => ({ ...x, ...patch }));
    setErrors((e) => {
      const keys = Object.keys(patch) as DraftField[];
      if ('kind' in patch || 'unit' in patch) keys.push('date', 'time', 'days', 'every');
      if (!keys.some((k) => k in e)) return e;
      const next = { ...e };
      for (const k of keys) delete next[k];
      return next;
    });
  };
  const toggleDay = (day: number) => set({ days: d.days.includes(day) ? d.days.filter((x) => x !== day) : [...d.days, day] });

  async function save() {
    const v = validateRoutine(d, Date.now(), base);
    setErrors(v.ok ? {} : v.errors);
    if (v.ok && (await form.save(v.input, botId))) goBack('/routines');
  }

  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.lg, paddingBottom: space.xxl }} keyboardShouldPersistTaps="handled">
        {base ? (
          <Text style={[text.small, { color: c.muted }]}>
            {botName(base.botId)} · {KIND_LABEL[base.kind]}
          </Text>
        ) : (
          <View style={{ gap: space.xs }}>
            <Text style={[text.small, { color: c.muted }]}>맡길 봇</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
              {(bots ?? [{ id: botId, name: botName(botId) }]).map((b) => (
                <ChoiceChip key={b.id} label={b.name} selected={b.id === botId} onPress={() => setBotId(b.id)} />
              ))}
            </View>
          </View>
        )}
        <TextField label="이름" value={d.name} onChangeText={(name) => set({ name })} placeholder="아침 브리핑" error={errors.name} />
        <TextField
          label="할 일"
          value={d.instruction}
          onChangeText={(instruction) => set({ instruction })}
          placeholder="오늘 일정과 할 일을 짧게 정리해 줘."
          multiline
          style={{ minHeight: 96, paddingTop: space.md, textAlignVertical: 'top' }}
          error={errors.instruction}
        />
        <View style={{ gap: space.xs }}>
          <Text style={[text.small, { color: c.muted }]}>언제</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
            {KINDS.map((k) => (
              <ChoiceChip key={k.kind} label={k.label} selected={d.kind === k.kind} onPress={() => set({ kind: k.kind })} />
            ))}
          </View>
        </View>
        {d.kind === 'once' ? (
          <TextField label="날짜 (예: 2026-12-31)" value={d.date} onChangeText={(date) => set({ date })} placeholder="2026-12-31" error={errors.date} />
        ) : null}
        {d.kind === 'weekly' ? (
          <View style={{ gap: space.xs }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
              {WEEK.map((day) => (
                <ChoiceChip key={day} label={DAY_LABEL[day]} a11y={`${DAY_LABEL[day]}요일`} selected={d.days.includes(day)} onPress={() => toggleDay(day)} />
              ))}
            </View>
            <ErrorText message={errors.days ?? null} />
          </View>
        ) : null}
        {d.kind === 'interval' ? (
          <View style={{ gap: space.sm }}>
            <TextField label="간격 (15분~7일)" value={d.every} onChangeText={(every) => set({ every })} keyboardType="number-pad" error={errors.every} />
            <View style={{ flexDirection: 'row', gap: space.sm }}>
              <ChoiceChip label="분마다" selected={d.unit === 'min'} onPress={() => set({ unit: 'min' })} />
              <ChoiceChip label="시간마다" selected={d.unit === 'hour'} onPress={() => set({ unit: 'hour' })} />
            </View>
          </View>
        ) : (
          <TextField label="시각 (24시간, 예: 09:00)" value={d.time} onChangeText={(time) => set({ time })} placeholder="09:00" keyboardType="numbers-and-punctuation" error={errors.time} />
        )}
        {d.kind === 'daily' || d.kind === 'weekly' ? <Text style={[text.small, { color: c.muted }]}>시각은 서버 시간대 기준이에요.</Text> : null}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
          <View style={{ flex: 1, gap: space.xs }}>
            <Text style={[text.body, { color: c.ink }]}>변화 없으면 알리지 않기</Text>
            <Text style={[text.small, { color: c.muted }]}>알릴 것이 없을 때는 대화에 아무것도 남기지 않아요.</Text>
          </View>
          <Toggle label="변화 없으면 알리지 않기" value={d.quiet} onChange={(quiet) => set({ quiet })} />
        </View>
        <TextField label="종료일 (선택, 그날까지 돌아요)" value={d.endDate} onChangeText={(endDate) => set({ endDate })} placeholder="비우면 계속 돌아요" error={errors.endDate} />
        <ErrorText message={form.error} />
        <Button label="저장" onPress={save} loading={form.saving} />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
