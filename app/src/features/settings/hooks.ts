import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/features/auth/auth';
import { ApiError } from '@/shared/api/client';
import { useLoad, useReloadOnFocus } from '@/shared/useLoad';
import { type Routine, routinesApi } from '../routines/api';
import { type Settings, settingsApi } from './api';
import { assistantChecks, checksOn } from './form';

export type { Settings };

/** 회원 설정(조용한 시간). 저장하면 서버가 돌려준 값을 보인다. */
export function useSettings() {
  const { token } = useAuth();
  const load = useCallback(
    () => (token ? settingsApi.get(token).then((r) => r.settings) : Promise.reject(new Error('로그인 필요'))),
    [token],
  );
  const { data, loading, failed, reload } = useLoad(load);
  useReloadOnFocus(reload);
  const [saved, setSaved] = useState<Settings | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setSaved(null), [data]);

  /** 저장했으면 true */
  const save = useCallback(
    async (s: Settings) => {
      if (!token || saving) return false;
      setSaving(true);
      setError(null);
      try {
        setSaved((await settingsApi.update(token, s)).settings);
        return true;
      } catch (e) {
        setError(e instanceof ApiError ? e.message : '저장하지 못했어요. 다시 눌러 주세요.');
        return false;
      } finally {
        setSaving(false);
      }
    },
    [token, saving],
  );
  return { settings: saved ?? data, loading, failed, reload, save, saving, error };
}

/**
 * 비서가 먼저 알려 주기 켜기·끄기. 비서의 "알아서 확인" 예약을 모두 함께 켜거나 끈다(하나라도 켜져 있으면 켜짐).
 * 보내는 동안은 누른 값으로 보이고, 끝나면 서버가 돌려준 예약으로 바꾼다.
 */
export function useProactive() {
  const { token } = useAuth();
  const load = useCallback(
    () => (token ? routinesApi.list(token, 'assistant').then((r) => assistantChecks(r.routines)) : Promise.reject(new Error('로그인 필요'))),
    [token],
  );
  const { data, loading, failed, reload } = useLoad(load);
  useReloadOnFocus(reload);
  const [saved, setSaved] = useState<Routine[] | null>(null);
  const [pending, setPending] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  useEffect(() => setSaved(null), [data]);
  const routines = saved ?? data;

  const set = useCallback(
    async (enabled: boolean) => {
      if (!token || !routines?.length || busy.current) return;
      busy.current = true;
      setPending(enabled);
      setError(null);
      const res = await Promise.allSettled(routines.map((r) => routinesApi.update(token, r.id, { enabled })));
      const next = res.map((x, i) => (x.status === 'fulfilled' ? x.value.routine : routines[i]));
      setSaved(next);
      if (res.some((x) => x.status === 'rejected')) setError('바꾸지 못했어요. 다시 눌러 주세요.');
      else if (enabled && !checksOn(next)) setError('더 돌 때가 없어 켜지 않았어요. 예약에서 일정이나 종료일을 고쳐 주세요.');
      busy.current = false;
      setPending(null);
    },
    [token, routines],
  );
  const on = pending ?? (routines ? checksOn(routines) : false);
  return { routines, on, set, saving: pending !== null, loading, failed, reload, error };
}
