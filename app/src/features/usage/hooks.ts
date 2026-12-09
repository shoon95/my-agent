import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/features/auth/auth';
import { ApiError } from '@/shared/api/client';
import { useLoad, useReloadOnFocus } from '@/shared/useLoad';
import { type LimitStatus, type MemberLimit, type MemberLimits, usageApi } from './api';
import { keepSaved, type LimitChange, type Saved } from './form';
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
  // 읽기와 저장 순서를 세는 번호. 읽기는 시작 때 번호를 받고, 저장은 끝날 때의 번호를 남긴다.
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (!token) throw new Error('로그인 필요');
    const started = ++seq.current;
    return { list: await usageApi.memberLimits(token), started };
  }, [token]);
  const { data, loading, failed, reload } = useLoad(load);
  const [changed, setChanged] = useState<Record<number, Saved<MemberLimit>>>({});
  const [savingId, setSavingId] = useState<number | null>(null);
  const [error, setError] = useState<{ id: number; message: string } | null>(null);
  // 저장한 뒤에 시작한 읽기만 저장한 값을 대신한다(저장 전에 보낸 읽기가 늦게 와도 덮지 않는다).
  useEffect(() => {
    if (data) setChanged((c) => keepSaved(c, data.started));
  }, [data]);

  const limits: MemberLimits | null = data
    ? { ...data.list, members: data.list.members.map((m) => changed[m.user.id]?.value ?? m) }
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
        setChanged((c) => ({ ...c, [userId]: { value: member, at: seq.current } }));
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
