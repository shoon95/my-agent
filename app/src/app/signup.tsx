import { Link } from 'expo-router';
import { useState } from 'react';
import { KeyboardAvoidingView, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, ErrorText, TextField } from '@/shared/ui/ui';
import { authApi } from '@/features/auth/api';
import { ApiError } from '@/shared/api/client';
import { deviceName, useAuth } from '@/features/auth/auth';
import { space, text, useTheme } from '@/shared/ui/theme';

export default function Signup() {
  const c = useTheme();
  const { signIn } = useAuth();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [signupCode, setSignupCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ field?: string; message: string } | null>(null);

  async function submit() {
    if (busy || !email || !password || !signupCode) return;
    setBusy(true);
    setError(null);
    try {
      await signIn(await authApi.signup({ name, email, password, signupCode, device: deviceName() }));
    } catch (e) {
      if (!(e instanceof ApiError)) return setError({ message: '가입하지 못했어요.' });
      const field =
        e.code === 'bad_email' || e.code === 'email_taken'
          ? 'email'
          : e.code === 'weak_password'
            ? 'password'
            : e.code === 'bad_signup_code'
              ? 'code'
              : undefined;
      setError({ field, message: e.message });
    } finally {
      setBusy(false);
    }
  }

  const fieldError = (f: string) => (error?.field === f ? error.message : null);

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ padding: space.xl, gap: space.xl, flexGrow: 1, justifyContent: 'center' }}>
          <View style={{ gap: space.sm }}>
            <Text style={[text.title, { color: c.ink }]}>나만의 비서 만들기</Text>
            <Text style={[text.body, { color: c.muted }]}>
              가입하면 대화할수록 나를 기억하는 비서가 생겨요. 폰·태블릿·컴퓨터 어디서든 같은 비서예요.
            </Text>
          </View>
          <View style={{ gap: space.lg }}>
            <TextField label="이름(비서가 부를 이름)" value={name} onChangeText={setName} autoComplete="name" />
            <TextField
              label="이메일"
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              autoComplete="email"
              keyboardType="email-address"
              error={fieldError('email')}
            />
            <TextField
              label="비밀번호(8자 이상)"
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoComplete="new-password"
              textContentType="newPassword"
              error={fieldError('password')}
            />
            <TextField
              label="가입 코드"
              value={signupCode}
              onChangeText={setSignupCode}
              autoCapitalize="none"
              error={fieldError('code')}
            />
            {error && !error.field ? <ErrorText message={error.message} /> : null}
            <Button label="가입하기" onPress={submit} loading={busy} disabled={!email || !password || !signupCode} />
          </View>
          <Link href="/login" style={[text.body, { color: c.accent, textAlign: 'center', padding: space.md }]}>
            이미 가입했어요 · 로그인
          </Link>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
