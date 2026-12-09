import { useCallback, useState } from 'react';
import { useAuth } from '@/features/auth/auth';
import { useLoad, useReloadOnFocus } from '@/shared/useLoad';
import { accountApi } from './api';

/** 내 정보와 로그인한 기기 목록, 이 기기 로그아웃 */
export function useAccount() {
  const { token, user: cached, signOut } = useAuth();
  const load = useCallback(() => (token ? accountApi.me(token) : Promise.reject(new Error('로그인 필요'))), [token]);
  const { data, loading, failed, reload } = useLoad(load);
  useReloadOnFocus(reload);
  const [signingOut, setSigningOut] = useState(false);

  /** 기존 signOut 그대로(푸시 해제 → 서버 로그아웃 → 기기 세션 지우기). 끝나면 로그인 화면으로 바뀐다. */
  const logout = useCallback(async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await signOut();
    } finally {
      setSigningOut(false);
    }
  }, [signOut, signingOut]);

  return {
    /** 서버에서 읽기 전에는 이 기기에 저장한 회원 정보(가입일 없음) */
    user: data?.user ?? (cached ? { ...cached, createdAt: null as number | null } : null),
    sessions: data?.sessions ?? null,
    loading,
    failed,
    reload,
    logout,
    signingOut,
  };
}
