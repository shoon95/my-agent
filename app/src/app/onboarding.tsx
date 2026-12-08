import { useEffect, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AssistantPicker } from '@/features/chat/AssistantPicker';
import { Button, ErrorText } from '@/shared/ui/ui';
import { botsApi } from '@/features/bots/api';
import { ApiError } from '@/shared/api/client';
import { useAuth } from '@/features/auth/auth';
import { AVATAR_COLORS, space, text, useTheme } from '@/shared/ui/theme';

/** Pickle 방식 온보딩: 비서 이름과 얼굴 색을 고르고 첫 대화로 간다. */
export default function Onboarding() {
  const c = useTheme();
  const { token, user, finishOnboarding } = useAuth();
  const [name, setName] = useState('');
  const [color, setColor] = useState<string>(AVATAR_COLORS[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 다른 기기에서 이미 이름을 정했으면 그 이름을 먼저 채워 둔다(새 기기에서 덮어쓰지 않게).
  useEffect(() => {
    if (!token) return;
    botsApi
      .bots(token)
      .then(({ bots }) => {
        const current = bots.find((b) => b.id === 'assistant')?.name;
        if (current && current !== '비서') setName((n) => n || current);
      })
      .catch(() => {});
  }, [token]);

  async function done() {
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      // 비서 이름은 서버에 저장해서 다른 기기에서도 같게 보인다. 비워 두면 서버에 있는 이름을 그대로 둔다.
      if (name.trim()) await botsApi.updateBot(token, 'assistant', { name: name.trim() });
      await finishOnboarding(color);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '저장하지 못했어요.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
      <ScrollView contentContainerStyle={{ padding: space.xl, gap: space.xxl, flexGrow: 1, justifyContent: 'center' }}>
        <View style={{ gap: space.sm }}>
          <Text style={[text.title, { color: c.ink }]}>{user?.name ? `${user.name}님의 비서` : '나의 비서'}</Text>
          <Text style={[text.body, { color: c.muted }]}>
            비서는 대화를 기억하고, 일을 다른 봇에게 나눠 맡기고, 필요할 때 먼저 말을 걸어요. 부를 이름과 얼굴을 골라 주세요.
            나중에 대화 화면에서 언제든 바꿀 수 있어요.
          </Text>
        </View>

        <AssistantPicker name={name} color={color} onName={setName} onColor={setColor} />

        <View style={{ gap: space.sm }}>
          <ErrorText message={error} />
          <Button label="시작하기" onPress={done} loading={busy} />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
