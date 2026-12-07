import { useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Avatar, Button, ErrorText, TextField } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { AVATAR_COLORS, space, text, useTheme } from '@/theme';

/** Pickle 방식 온보딩: 비서 이름과 얼굴 색을 고르고 첫 대화로 간다. */
export default function Onboarding() {
  const c = useTheme();
  const { token, user, finishOnboarding } = useAuth();
  const [name, setName] = useState('비서');
  const [color, setColor] = useState<string>(AVATAR_COLORS[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function done() {
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      // 비서 이름은 서버에 저장해서 다른 기기에서도 같게 보인다.
      if (name.trim() && name.trim() !== '비서') await api.updateBot(token, 'assistant', { name: name.trim() });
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
          </Text>
        </View>

        <View style={{ alignItems: 'center', gap: space.md }}>
          <Avatar name={name || '비서'} color={color} size={88} />
          <Text style={[text.heading, { color: c.ink }]}>{name || '비서'}</Text>
        </View>

        <TextField label="비서 이름" value={name} onChangeText={setName} maxLength={20} />

        <View style={{ gap: space.sm }}>
          <Text style={[text.small, { color: c.muted }]}>얼굴 색</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.md }}>
            {AVATAR_COLORS.map((col) => (
              <Pressable
                key={col}
                accessibilityRole="radio"
                accessibilityState={{ selected: col === color }}
                accessibilityLabel={`색 ${col}`}
                onPress={() => setColor(col)}
                style={{
                  width: 48,
                  height: 48,
                  borderRadius: 24,
                  backgroundColor: col,
                  borderWidth: col === color ? 3 : 0,
                  borderColor: c.ink,
                }}
              />
            ))}
          </View>
        </View>

        <View style={{ gap: space.sm }}>
          <ErrorText message={error} />
          <Button label="시작하기" onPress={done} loading={busy} />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
