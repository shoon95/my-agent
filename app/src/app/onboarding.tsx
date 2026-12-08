import { ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AssistantPicker } from '@/features/chat/AssistantPicker';
import { Button, ErrorText } from '@/shared/ui/ui';
import { useOnboarding } from '@/features/onboarding/hooks';
import { space, text, useTheme } from '@/shared/ui/theme';

/** 온보딩: 비서 이름과 얼굴 색을 고르고 첫 대화로 간다. */
export default function Onboarding() {
  const c = useTheme();
  const { userName, name, setName, color, setColor, busy, error, done } = useOnboarding();

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
      <ScrollView contentContainerStyle={{ padding: space.xl, gap: space.xxl, flexGrow: 1, justifyContent: 'center' }}>
        <View style={{ gap: space.sm }}>
          <Text style={[text.title, { color: c.ink }]}>{userName ? `${userName}님의 비서` : '나의 비서'}</Text>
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
