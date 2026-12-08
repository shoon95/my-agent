import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { ActivityIndicator, View } from 'react-native';
import { AuthProvider, useAuth } from '@/features/auth/auth';
import { EventsProvider } from '@/features/chat/chat';
import { useTheme } from '@/shared/ui/theme';

function RootStack() {
  const { ready, token, onboarded } = useAuth();
  const c = useTheme();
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
      {/* 다 끝나면 봇 목록, 봇별 대화, 승인 */}
      <Stack.Protected guard={signedIn && onboarded}>
        <Stack.Screen name="index" />
        <Stack.Screen name="bot/[id]" />
        <Stack.Screen name="approvals" />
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
