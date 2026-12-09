import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/features/auth/auth';
import { ApiError } from '@/shared/api/client';
import { useLoad, useReloadOnFocus } from '@/shared/useLoad';
import { type Routine, type RoutineInput, type RoutineRun, routinesApi } from './api';
import { changedFields } from './form';
import { hasRunning } from './format';

const NO_LOGIN = () => Promise.reject(new Error('로그인 필요'));
const errorText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
/** 실행 중인 기록이 있으면 이만큼 뒤에 다시 읽는다. */
const POLL_MS = 4000;

/**
 * 켜기·끄기. 보내는 동안은 누른 값으로 보이고, 끝나면 서버가 돌려준 예약으로 그 줄을 바꾼다.
 * 켜려 했는데 서버가 끈 채로 돌려주면(더 돌 때가 없음) 까닭을 알린다. data가 새로 읽히면 덮어쓴 값을 버린다.
 */
function useToggle(data: unknown) {
  const { token } = useAuth();
  const [saved, setSaved] = useState<Record<number, Routine>>({});
  const [pending, setPending] = useState<Record<number, boolean>>({});
  const [errors, setErrors] = useState<Record<number, string>>({});
  const inflight = useRef(new Set<number>());
  useEffect(() => setSaved({}), [data]);

  const toggle = useCallback(
    async (id: number, enabled: boolean) => {
      if (!token || inflight.current.has(id)) return;
      inflight.current.add(id);
      setPending((p) => ({ ...p, [id]: enabled }));
      setErrors(({ [id]: _, ...rest }) => rest);
      try {
        const { routine } = await routinesApi.update(token, id, { enabled });
        setSaved((s) => ({ ...s, [id]: routine }));
        if (enabled && !routine.enabled)
          setErrors((e) => ({ ...e, [id]: '더 돌 때가 없어 켜지 않았어요. 일정이나 종료일을 고쳐 주세요.' }));
      } catch (e) {
        setErrors((x) => ({ ...x, [id]: errorText(e, '바꾸지 못했어요. 다시 눌러 주세요.') }));
      } finally {
        inflight.current.delete(id);
        setPending(({ [id]: _, ...rest }) => rest);
      }
    },
    [token],
  );
  const apply = useCallback(
    (r: Routine): Routine => {
      const cur = saved[r.id] ?? r;
      return { ...cur, enabled: pending[r.id] ?? cur.enabled };
    },
    [saved, pending],
  );
  return { toggle, apply, pending, errors };
}

/** 예약 목록(botId를 주면 그 봇 것만). 대화로 만든 예약도 같은 목록에 있다. */
export function useRoutineList(botId?: string) {
  const { token } = useAuth();
  const load = useCallback(() => (token ? routinesApi.list(token, botId).then((r) => r.routines) : NO_LOGIN()), [token, botId]);
  const { data, loading, failed, reload } = useLoad(load);
  useReloadOnFocus(reload);
  const { toggle, apply, pending, errors } = useToggle(data);
  const routines = useMemo(() => data?.map(apply) ?? null, [data, apply]);
  return { routines, loading, failed, reload, toggle, pending, errors };
}

/** 예약 하나와 최근 실행 기록. 지금 실행, 켜기·끄기, 지우기. 실행 중인 기록이 있으면 끝날 때까지 다시 읽는다. */
export function useRoutine(id: number) {
  const { token } = useAuth();
  const load = useCallback(async () => {
    if (!token) return NO_LOGIN();
    // 목록에 없으면(지워짐) 실행 기록을 읽지 않고 "없는 예약"으로 보인다. 읽는 사이 지워져 404가 와도 같다.
    const { routines } = await routinesApi.list(token);
    const routine = routines.find((r) => r.id === id) ?? null;
    if (!routine) return { routine: null, runs: [] as RoutineRun[] };
    try {
      return { routine, runs: (await routinesApi.runs(token, id)).runs };
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return { routine: null, runs: [] as RoutineRun[] };
      throw e;
    }
  }, [token, id]);
  const { data, loading, failed, reload } = useLoad(load);
  useReloadOnFocus(reload);
  const { toggle, apply, pending, errors } = useToggle(data);
  const [acting, setActing] = useState<'run' | 'remove' | null>(null);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  /** 지우기 실패 문구. 지우기 버튼 바로 아래에 보인다(위쪽 실행 안내와 따로). */
  const [removeError, setRemoveError] = useState<string | null>(null);

  const running = hasRunning(data?.runs ?? []);
  // 돌던 실행이 끝나면 "시작했어요·이미 실행 중이에요" 안내를 지운다(결과는 아래 기록에 보인다).
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !running) setNotice((n) => (n?.error ? n : null));
    wasRunning.current = running;
  }, [running]);
  useEffect(() => {
    if (!running || loading) return;
    const t = setTimeout(reload, POLL_MS);
    return () => clearTimeout(t);
  }, [running, loading, reload]);

  const runNow = useCallback(async () => {
    if (!token || acting) return;
    setActing('run');
    setNotice(null);
    try {
      await routinesApi.runNow(token, id);
      setNotice({ text: '지금 실행을 시작했어요. 결과는 대화와 아래 기록에 보여요.', error: false });
    } catch (e) {
      const busy = e instanceof ApiError && e.code === 'routine_running';
      setNotice({ text: busy ? '이미 실행 중이에요. 끝나면 아래 기록에 보여요.' : errorText(e, '실행하지 못했어요. 다시 눌러 주세요.'), error: !busy });
    } finally {
      setActing(null);
      reload();
    }
  }, [token, id, acting, reload]);

  /** 지웠으면 true */
  const remove = useCallback(async () => {
    if (!token || acting) return false;
    setActing('remove');
    setRemoveError(null);
    try {
      await routinesApi.remove(token, id);
      return true;
    } catch (e) {
      setRemoveError(errorText(e, '지우지 못했어요. 다시 눌러 주세요.'));
      return false;
    } finally {
      setActing(null);
    }
  }, [token, id, acting]);

  /** 지우기 확인을 닫거나 다시 열 때 지난 실패 문구를 지운다. */
  const clearRemoveError = useCallback(() => setRemoveError(null), []);

  const routine = data?.routine ? apply(data.routine) : (data?.routine ?? null);
  return {
    routine,
    runs: data?.runs ?? null,
    loading,
    failed,
    reload,
    toggle: (on: boolean) => toggle(id, on),
    toggling: id in pending,
    toggleError: errors[id] ?? null,
    runNow,
    remove,
    clearRemoveError,
    acting,
    notice,
    removeError,
  };
}

/** 예약 만들기(id 없음)·고치기. 고칠 때는 바뀐 항목만 보낸다. */
export function useRoutineForm(id: number | null) {
  const { token } = useAuth();
  const load = useCallback(async () => {
    if (id === null) return null;
    if (!token) return NO_LOGIN();
    const { routines } = await routinesApi.list(token);
    const r = routines.find((x) => x.id === id);
    if (!r) throw new Error('없는 예약');
    return r;
  }, [token, id]);
  const { data: base, loading, failed, reload } = useLoad(load);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** 저장했으면 true */
  const save = useCallback(
    async (input: RoutineInput, botId: string) => {
      if (!token || saving) return false;
      setSaving(true);
      setError(null);
      try {
        if (base) await routinesApi.update(token, base.id, changedFields(base, input));
        else await routinesApi.create(token, { ...input, botId });
        return true;
      } catch (e) {
        setError(errorText(e, '저장하지 못했어요. 다시 눌러 주세요.'));
        return false;
      } finally {
        setSaving(false);
      }
    },
    [token, saving, base],
  );
  return { base, loading: id !== null && loading, failed, reload, save, saving, error };
}
