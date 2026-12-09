import { router } from 'expo-router';
import { useState } from 'react';
import { KeyboardAvoidingView, ScrollView, Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { checkName, LIMITS } from '@/features/dev/form';
import { useCreateWorker } from '@/features/dev/hooks';
import { TokenPanel } from '@/features/dev/parts';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText, ScreenHeader, TextField } from '@/shared/ui/ui';

/** 컴퓨터 등록(dev/workers/new): 이름을 정하면 작업자 토큰을 한 번만 보이고 설치 방법을 안내한다. */
export default function NewWorker() {
  const c = useTheme();
  const cr = useCreateWorker();
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [made, setMade] = useState<{ id: number; token: string } | null>(null);

  async function create() {
    const bad = checkName(name, '컴퓨터');
    setNameError(bad);
    if (bad) return;
    const r = await cr.create(name.trim());
    if (r) setMade({ id: r.worker.id, token: r.token });
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title="컴퓨터 등록" />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.lg, paddingBottom: space.xxl }} keyboardShouldPersistTaps="handled">
          {made ? (
            <TokenPanel token={made.token} onDone={() => router.replace({ pathname: '/dev/workers/[id]', params: { id: String(made.id) } })} />
          ) : (
            <>
              <Text style={[text.small, { color: c.muted }]}>
                개발 작업을 할 컴퓨터에 이름을 붙여요. 등록하면 그 컴퓨터의 작업자 프로그램에 넣을 토큰을 한 번만 보여 줘요.
              </Text>
              <TextField
                label={`이름 (${LIMITS.name}자까지)`}
                value={name}
                onChangeText={(v) => (setName(v), setNameError(null), cr.clearError())}
                placeholder="예: 집 맥미니"
                error={nameError ?? (cr.error?.field === 'name' ? cr.error.text : null)}
              />
              <ErrorText message={cr.error && !cr.error.field ? cr.error.text : null} />
              <Button label="등록" onPress={create} loading={cr.busy === 'create'} />
            </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
