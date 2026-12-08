import { Link } from 'expo-router';
import { useState } from 'react';
import { KeyboardAvoidingView, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, ErrorText, TextField } from '@/shared/ui/ui';
import { authApi } from '@/features/auth/api';
import { ApiError } from '@/shared/api/client';
import { deviceName, useAuth } from '@/features/auth/auth';
import { space, text, useTheme } from '@/shared/ui/theme';

export default function Login() {
  const c = useTheme();
  const { signIn } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    // 키보드 완료 키로도 불리므로 버튼과 같은 조건으로 막는다(중복·빈 요청 방지).
    if (busy || !email || !password) return;
    setBusy(true);
    setError(null);
    try {
      await signIn(await authApi.login({ email, password, device: deviceName() }));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '로그인하지 못했어요.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ padding: space.xl, gap: space.xl, flexGrow: 1, justifyContent: 'center' }}>
          <View style={{ gap: space.sm }}>
            <Text style={[text.title, { color: c.ink }]}>다시 만나서 반가워요</Text>
            <Text style={[text.body, { color: c.muted }]}>로그인하면 다른 기기에서 나눈 대화도 이어서 볼 수 있어요.</Text>
          </View>
          <View style={{ gap: space.lg }}>
            <TextField
              label="이메일"
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              autoComplete="email"
              keyboardType="email-address"
              textContentType="emailAddress"
            />
            <TextField
              label="비밀번호"
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoComplete="current-password"
              textContentType="password"
              onSubmitEditing={submit}
            />
            <ErrorText message={error} />
            <Button label="로그인" onPress={submit} loading={busy} disabled={!email || !password} />
          </View>
          <Link href="/signup" style={[text.body, { color: c.accent, textAlign: 'center', padding: space.md }]}>
            처음이에요 · 가입하기
          </Link>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
