import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/features/auth/auth';
import { ApiError } from '@/shared/api/client';
import { useLoad, useReloadOnFocus } from '@/shared/useLoad';
import { type Routine, routinesApi } from '../routines/api';
import { type Settings, settingsApi } from './api';
import { assistantChecks, checksOn, checksToChange, DEFAULT_CHECK, proactiveError } from './form';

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
 * 예약이 하나도 없으면 켤 때 기본 확인 예약을 새로 만든다. 원하는 값과 다른 예약만 보낸다.
 * 일부만 바뀌면 원하던 값(retry)을 남겨, 스위치는 그 값으로 보이고 "다시 시도"로 남은 예약에 같은 값을 보낸다.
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
  const [retry, setRetry] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  // 예약을 새로 읽으면(화면에 다시 들어옴 등) 서버 상태를 그대로 보인다. 일부 실패 때 남긴 값도 버린다.
  useEffect(() => {
    setSaved(null);
    setRetry(null);
  }, [data]);
  const routines = saved ?? data;

  const set = useCallback(
    async (enabled: boolean) => {
      if (!token || !routines || busy.current) return;
      busy.current = true;
      setPending(enabled);
      setError(null);
      try {
        let list = routines;
        if (!list.length) {
          if (!enabled) return;
          // 앞서 만들기 응답만 못 받았을 수 있으니 서버 목록을 다시 보고, 정말 없을 때만 만든다(같은 예약이 둘 생기지 않게).
          list = assistantChecks((await routinesApi.list(token, 'assistant')).routines);
          if (!list.length) {
            const { routine } = await routinesApi.create(token, DEFAULT_CHECK);
            setSaved([routine]);
            setRetry(null);
            return;
          }
          setSaved(list);
        }
        const targets = checksToChange(list, enabled);
        const res = await Promise.allSettled(targets.map((r) => routinesApi.update(token, r.id, { enabled })));
        const done = new Map<number, Routine>();
        res.forEach((x, i) => x.status === 'fulfilled' && done.set(targets[i].id, x.value.routine));
        const next = list.map((r) => done.get(r.id) ?? r);
        setSaved(next);
        if (res.some((x) => x.status === 'rejected')) {
          setRetry(enabled);
          setError('일부를 바꾸지 못했어요. 다시 시도해 주세요.');
        } else {
          setRetry(null);
          if (enabled && !checksOn(next)) setError('더 돌 때가 없어 켜지 않았어요. 예약에서 일정이나 종료일을 고쳐 주세요.');
        }
      } catch (e) {
        setError(proactiveError(e instanceof ApiError ? e.code : null, enabled));
      } finally {
        busy.current = false;
        setPending(null);
      }
    },
    [token, routines],
  );
  const on = pending ?? retry ?? (routines ? checksOn(routines) : false);
  return { routines, on, set, retry: retry === null ? null : () => set(retry), saving: pending !== null, loading, failed, reload, error };
}

