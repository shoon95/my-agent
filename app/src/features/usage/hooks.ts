import { useCallback } from 'react';
import { useAuth } from '@/features/auth/auth';
import { useLoad } from '@/shared/useLoad';
import { usageApi } from './api';

/** 사용량 화면: 열 때와 다시 불러오기를 누를 때 읽는다. */
export function useUsage() {
  const { token } = useAuth();
  const load = useCallback(() => (token ? usageApi.usage(token) : Promise.reject(new Error('로그인 필요'))), [token]);
  const { data, ...rest } = useLoad(load);
  return { usage: data, ...rest };
}
