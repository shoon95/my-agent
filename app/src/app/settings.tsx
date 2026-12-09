import { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { type SettingsDraft, type SettingsErrors, settingsDraft, validateSettings } from '@/features/settings/form';
import { type Settings, useSettings } from '@/features/settings/hooks';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText, goBack, LoadFailed, ScreenHeader, TextField } from '@/shared/ui/ui';

/** 먼저 말 걸기 설정: 조용한 시간과 하루 최대 횟수. 예약 실행에 씌운다. */
export default function SettingsScreen() {
  const c = useTheme();
  const s = useSettings();
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title="먼저 말 걸기" />
      {s.settings ? (
        <Form initial={s.settings} s={s} />
      ) : s.failed ? (
        <View style={{ paddingHorizontal: space.lg }}>
          <LoadFailed message="설정을 불러오지 못했어요." onRetry={s.reload} />
        </View>
      ) : (
        <ActivityIndicator color={c.accent} style={{ padding: space.xl }} />
      )}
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
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.lg }} keyboardShouldPersistTaps="handled">
        <Text style={[text.small, { color: c.muted }]}>
          조용한 시간에 돌 차례가 된 예약은 그 시간이 끝날 때로 미뤄져요. 시작과 끝을 같게 두면 조용한 시간이 없어요. 시각은 서버
          시간대 기준이에요.
        </Text>
        <View style={{ flexDirection: 'row', gap: space.md }}>
          <View style={{ flex: 1 }}>
            <TextField label="조용한 시간 시작" value={d.quietStart} onChangeText={(quietStart) => set({ quietStart })} placeholder="23:00" keyboardType="numbers-and-punctuation" error={errors.quietStart} />
          </View>
          <View style={{ flex: 1 }}>
            <TextField label="끝" value={d.quietEnd} onChangeText={(quietEnd) => set({ quietEnd })} placeholder="08:00" keyboardType="numbers-and-punctuation" error={errors.quietEnd} />
          </View>
        </View>
        <TextField
          label="하루 최대 먼저 말 걸기 (0~50번)"
          value={d.dailyProactiveMax}
          onChangeText={(dailyProactiveMax) => set({ dailyProactiveMax })}
          keyboardType="number-pad"
          error={errors.dailyProactiveMax}
        />
        <Text style={[text.small, { color: c.muted }]}>
          예약이 대화에 메시지를 남긴 횟수를 자정부터 세요. 조용히 끝난 실행과 직접 누른 지금 실행은 세지 않아요. 0이면 먼저 말을 걸지
          않아요.
        </Text>
        <ErrorText message={s.error} />
        <Button label="저장" onPress={save} loading={s.saving} />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
