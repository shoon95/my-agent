import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { ActivityIndicator, View } from 'react-native';
import { AuthProvider, useAuth } from '@/features/auth/auth';
import { EventsProvider } from '@/features/chat/chat';
import { usePush } from '@/features/push/hooks';
import { useTheme } from '@/shared/ui/theme';

function RootStack() {
  const { ready, token, onboarded } = useAuth();
  const c = useTheme();
  // 푸시 등록과 알림을 눌렀을 때 화면 열기. 로그인·온보딩 전에는 아무것도 하지 않는다.
  usePush();
  if (!ready) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: c.bg }}>
        <ActivityIndicator color={c.accent} />
      </View>
    );
  }
  const signedIn = !!token;
  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: c.bg } }}>
      {/* 로그인 전: 가입·로그인만 */}
      <Stack.Protected guard={!signedIn}>
        <Stack.Screen name="login" />
        <Stack.Screen name="signup" />
      </Stack.Protected>
      {/* 로그인했지만 온보딩 전 */}
      <Stack.Protected guard={signedIn && !onboarded}>
        <Stack.Screen name="onboarding" />
      </Stack.Protected>
      {/* 다 끝나면 봇 목록, 봇별 대화·설정, 할 일·승인·예약·스킬·연결·개발·사용량(관리자는 구성원 한도)·기억·계정, 단톡방 */}
      <Stack.Protected guard={signedIn && onboarded}>
        <Stack.Screen name="index" />
        <Stack.Screen name="bot/[id]" />
        <Stack.Screen name="new-bot" />
        <Stack.Screen name="bots/[id]/index" />
        <Stack.Screen name="bots/[id]/edit" />
        <Stack.Screen name="bots/[id]/instructions" />
        <Stack.Screen name="bots/[id]/skills" />
        <Stack.Screen name="bots/[id]/tools" />
        <Stack.Screen name="bots/[id]/connections" />
        <Stack.Screen name="bots/[id]/advanced" />
        <Stack.Screen name="tasks" />
        <Stack.Screen name="approvals" />
        <Stack.Screen name="handoff/[id]" />
        <Stack.Screen name="logins/index" />
        <Stack.Screen name="logins/[id]" />
        <Stack.Screen name="usage" />
        <Stack.Screen name="limits" />
        <Stack.Screen name="routines/index" />
        <Stack.Screen name="routines/[id]" />
        <Stack.Screen name="routines/edit" />
        <Stack.Screen name="skills/index" />
        <Stack.Screen name="skills/[id]" />
        <Stack.Screen name="connections/index" />
        <Stack.Screen name="connections/new" />
        <Stack.Screen name="connections/github" />
        <Stack.Screen name="connections/[id]" />
        <Stack.Screen name="oauth" />
        <Stack.Screen name="settings" />
        <Stack.Screen name="memory" />
        <Stack.Screen name="account" />
        <Stack.Screen name="rooms/new" />
        <Stack.Screen name="rooms/[id]/index" />
        <Stack.Screen name="rooms/[id]/settings" />
        <Stack.Screen name="dev/index" />
        <Stack.Screen name="dev/workers/new" />
        <Stack.Screen name="dev/workers/[id]" />
        <Stack.Screen name="dev/projects/edit" />
        <Stack.Screen name="dev/jobs/[id]" />
      </Stack.Protected>
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <AuthProvider>
      <StatusBar style="auto" />
      <EventsProvider>
        <RootStack />
      </EventsProvider>
    </AuthProvider>
  );
}
