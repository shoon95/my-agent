import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Toggle } from '@/features/routines/parts';
import { type SettingsDraft, type SettingsErrors, settingsDraft, validateSettings } from '@/features/settings/form';
import { type Settings, useProactive, useSettings } from '@/features/settings/hooks';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText, goBack, LoadFailed, ScreenHeader, SectionTitle, TextField } from '@/shared/ui/ui';

/** 비서가 먼저 알려 주려고 보는 것 */
const WATCHES = ['다른 봇·단톡방 대화', '맡긴 일의 결과와 실패', '기다리는 승인', '연결한 Google의 새 메일과 바뀐 일정'];

/**
 * 비서가 먼저 알려 주기: 켜기(비서의 "알아서 확인" 예약을 함께 켜고 끈다), 보는 것, 방해 금지 시간.
 * 먼저 말하는 횟수는 정하지 않는다(비서가 알릴 일이 있을 때만 말한다).
 */
export default function SettingsScreen() {
  const c = useTheme();
  const s = useSettings();
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title="비서가 먼저 알려 주기" />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.lg }} keyboardShouldPersistTaps="handled">
          <Proactive />
          <View>
            <SectionTitle title="방해 금지 시간" />
            {s.settings ? (
              <Form initial={s.settings} s={s} />
            ) : s.failed ? (
              <LoadFailed message="설정을 불러오지 못했어요." onRetry={s.reload} />
            ) : (
              <ActivityIndicator color={c.accent} style={{ padding: space.xl }} />
            )}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function Proactive() {
  const c = useTheme();
  const p = useProactive();
  return (
    <View style={{ gap: space.md }}>
      {p.routines === null ? (
        p.failed ? <LoadFailed message="예약을 불러오지 못했어요." onRetry={p.reload} /> : <ActivityIndicator color={c.accent} />
      ) : p.routines.length ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
          <Text style={[text.heading, { color: c.ink, flex: 1 }]}>켜기</Text>
          <Toggle label="비서가 먼저 알려 주기 켜기" value={p.on} onChange={(v) => void p.set(v)} disabled={p.saving} />
        </View>
      ) : (
        <View style={{ gap: space.sm, alignItems: 'flex-start' }}>
          <Text style={[text.small, { color: c.muted }]}>비서의 "알아서 확인" 예약이 없어 먼저 알려 줄 수 없어요. 예약 화면에서 만들 수 있어요.</Text>
          <Button label="예약 보기" variant="outline" onPress={() => router.push('/routines')} />
        </View>
      )}
      <ErrorText message={p.error} />
      <View style={{ gap: space.xs }}>
        <Text style={[text.heading, { color: c.ink }]}>보는 것</Text>
        {WATCHES.map((w) => (
          <Text key={w} style={[text.body, { color: c.ink }]}>{`• ${w}`}</Text>
        ))}
      </View>
      <Text style={[text.small, { color: c.muted }]}>알릴 일이 있을 때만 말하고, 횟수는 정해 두지 않아요.</Text>
    </View>
  );
}

function Form({ initial, s }: { initial: Settings; s: ReturnType<typeof useSettings> }) {
  const c = useTheme();
  const [d, setD] = useState<SettingsDraft>(() => settingsDraft(initial));
  const [errors, setErrors] = useState<SettingsErrors>({});
  /** 칸을 고치면 그 칸의 오류 문구를 지운다. */
  const set = (patch: Partial<SettingsDraft>) => {
    setD((x) => ({ ...x, ...patch }));
    setErrors((e) => {
      const keys = Object.keys(patch) as (keyof SettingsErrors)[];
      if (!keys.some((k) => k in e)) return e;
      const next = { ...e };
      for (const k of keys) delete next[k];
      return next;
    });
  };

  async function save() {
    const v = validateSettings(d);
    setErrors(v.ok ? {} : v.errors);
    if (v.ok && (await s.save(v.settings))) goBack('/routines');
  }

  return (
    <View style={{ gap: space.lg }}>
      <Text style={[text.small, { color: c.muted }]}>
        이 시간에 돌 차례가 된 예약은 그 시간이 끝날 때로 미뤄져요. 시작과 끝을 같게 두면 방해 금지 시간이 없어요. 시각은 서버
        시간대 기준이에요.
      </Text>
      <View style={{ flexDirection: 'row', gap: space.md }}>
        <View style={{ flex: 1 }}>
          <TextField label="시작" value={d.quietStart} onChangeText={(quietStart) => set({ quietStart })} placeholder="23:00" keyboardType="numbers-and-punctuation" error={errors.quietStart} />
        </View>
        <View style={{ flex: 1 }}>
          <TextField label="끝" value={d.quietEnd} onChangeText={(quietEnd) => set({ quietEnd })} placeholder="08:00" keyboardType="numbers-and-punctuation" error={errors.quietEnd} />
        </View>
      </View>
      <ErrorText message={s.error} />
      <Button label="저장" onPress={save} loading={s.saving} />
    </View>
  );
}
