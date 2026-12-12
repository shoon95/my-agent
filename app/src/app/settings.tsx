import { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { type SettingsDraft, type SettingsErrors, settingsDraft, validateSettings } from '@/features/settings/form';
import { type Settings, useSettings } from '@/features/settings/hooks';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText, goBack, LoadFailed, ScreenHeader, TextField } from '@/shared/ui/ui';

/**
 * 방해 금지 시간. 비서가 먼저 알려 주기는 끄고 켜는 설정이 아니라 기본 동작이라(사용자 결정 2026-12-12)
 * 사용자는 이 시간만 정한다.
 */
export default function SettingsScreen() {
  const c = useTheme();
  const s = useSettings();
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title="방해 금지 시간" />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.lg }} keyboardShouldPersistTaps="handled">
          {s.settings ? (
            <Form initial={s.settings} s={s} />
          ) : s.failed ? (
            <LoadFailed message="설정을 불러오지 못했어요." onRetry={s.reload} />
          ) : (
            <ActivityIndicator color={c.accent} style={{ padding: space.xl }} />
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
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
        이 시간에는 비서와 봇이 먼저 말을 걸지 않아요. 그 사이 생긴 소식과 이 시간에 돌 예약은 시간이 끝나면 챙겨요. 그 전에
        끝나는 예약과 웹훅으로 도는 예약은 건너뛰어요. 시작과 끝을 같게 두면 방해 금지 시간이 없어요. 시각은 서버 시간대 기준이에요.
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
