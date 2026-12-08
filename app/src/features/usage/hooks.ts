import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/features/auth/auth';
import { ApiError } from '@/shared/api/client';
import { useLoad, useReloadOnFocus } from '@/shared/useLoad';
import { type LimitStatus, type MemberLimit, type MemberLimits, usageApi } from './api';
import type { LimitChange } from './form';
import { canManageLimits } from './format';

export type { LimitStatus, MemberLimit };

/**
 * 사용량 화면: 열 때, 다른 화면에서 돌아올 때, 다시 불러오기를 누를 때 읽는다.
 * admin은 관리자인지(구성원 한도 메뉴를 보일지)다. 이것을 못 읽어도 사용량은 보인다.
 */
export function useUsage() {
  const { token } = useAuth();
  const load = useCallback(async () => {
    if (!token) throw new Error('로그인 필요');
    const [usage, admin] = await Promise.all([
      usageApi.usage(token),
      usageApi.me(token).then(canManageLimits, () => false),
    ]);
    return { usage, admin };
  }, [token]);
  const { data, ...rest } = useLoad(load);
  useReloadOnFocus(rest.reload);
  return { usage: data?.usage ?? null, admin: data?.admin ?? false, ...rest };
}

/** 구성원 한도(관리자만). 바꾸면 서버가 돌려준 그 구성원 값으로 목록을 고친다. */
export function useMemberLimits() {
  const { token } = useAuth();
  const load = useCallback(() => (token ? usageApi.memberLimits(token) : Promise.reject(new Error('로그인 필요'))), [token]);
  const { data, loading, failed, reload } = useLoad(load);
  const [changed, setChanged] = useState<Record<number, MemberLimit>>({});
  const [savingId, setSavingId] = useState<number | null>(null);
  const [error, setError] = useState<{ id: number; message: string } | null>(null);
  // 새로 읽으면 그 값이 맞다.
  useEffect(() => setChanged({}), [data]);

  const limits: MemberLimits | null = data
    ? { ...data, members: data.members.map((m) => changed[m.user.id] ?? m) }
    : null;

  /** 바꿨으면 true */
  const save = useCallback(
    async (userId: number, change: LimitChange) => {
      if (!token || savingId !== null) return false;
      setSavingId(userId);
      setError(null);
      try {
        const { member } =
          change.kind === 'reset'
            ? await usageApi.resetLimit(token, userId)
            : await usageApi.setLimit(token, userId, change.dailyUsd);
        setChanged((c) => ({ ...c, [userId]: member }));
        return true;
      } catch (e) {
        setError({ id: userId, message: e instanceof ApiError ? e.message : '바꾸지 못했어요. 다시 눌러 주세요.' });
        return false;
      } finally {
        setSavingId(null);
      }
    },
    [token, savingId],
  );

  const clearError = useCallback(() => setError(null), []);
  return { limits, loading, failed, reload, save, savingId, error, clearError };
}
