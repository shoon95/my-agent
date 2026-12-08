import { useState } from 'react';
import { authApi } from './api';
import { deviceName, useAuth } from './auth';
import { loginError, type SignupError, signupError } from './errors';

export function useLogin() {
  const { signIn } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function login(email: string, password: string) {
    // 키보드 완료 키로도 불리므로 버튼과 같은 조건으로 막는다(중복·빈 요청 방지).
    if (busy || !email || !password) return;
    setBusy(true);
    setError(null);
    try {
      await signIn(await authApi.login({ email, password, device: deviceName() }));
    } catch (e) {
      setError(loginError(e));
    } finally {
      setBusy(false);
    }
  }

  return { login, busy, error };
}

export type SignupInput = { name: string; email: string; password: string; signupCode: string };

export function useSignup() {
  const { signIn } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SignupError | null>(null);

  async function signup(input: SignupInput) {
    if (busy || !input.email || !input.password || !input.signupCode) return;
    setBusy(true);
    setError(null);
    try {
      await signIn(await authApi.signup({ ...input, device: deviceName() }));
    } catch (e) {
      setError(signupError(e));
    } finally {
      setBusy(false);
    }
  }

  return { signup, busy, error };
}
