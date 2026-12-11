import { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { type SettingsDraft, type SettingsErrors, settingsDraft, validateSettings } from '@/features/settings/form';
import { type Settings, useSettings } from '@/features/settings/hooks';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText, goBack, LoadFailed, ScreenHeader, TextField } from '@/shared/ui/ui';

/** 먼저 말 걸기 설정: 조용한 시간. 예약 실행에 씌운다. 먼저 말하는 횟수는 정하지 않는다(비서가 필요할 때만 말한다). */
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
        <Text style={[text.small, { color: c.muted }]}>
          비서는 횟수를 정해 두지 않고, 새 소식을 보고 알릴 일이 있을 때만 먼저 말해요. 끄려면 예약에서 "알아서 확인"을 꺼 주세요.
        </Text>
        <ErrorText message={s.error} />
        <Button label="저장" onPress={save} loading={s.saving} />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
