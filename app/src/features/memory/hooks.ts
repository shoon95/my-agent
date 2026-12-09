import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/features/auth/auth';
import { ApiError } from '@/shared/api/client';
import { useLoad, useReloadOnFocus } from '@/shared/useLoad';
import { type Memory, memoryApi } from './api';
import { visibleMemories } from './format';

export type { Memory };

/** 기억 목록과 하나씩 지우기. 지운 기억은 다시 읽지 않아도 목록에서 바로 빠진다. */
export function useMemories() {
  const { token } = useAuth();
  const load = useCallback(
    () => (token ? memoryApi.list(token).then((r) => r.memories) : Promise.reject(new Error('로그인 필요'))),
    [token],
  );
  const { data, loading, failed, reload } = useLoad(load);
  useReloadOnFocus(reload);
  const [removed, setRemoved] = useState<ReadonlySet<number>>(new Set());
  const [removing, setRemoving] = useState<number | null>(null);
  /** 지우기 실패 문구. 그 기억 바로 아래에 보인다. */
  const [errors, setErrors] = useState<Record<number, string>>({});
  const busy = useRef(false);
  // 새로 읽은 목록에는 지운 기억이 없으니 따로 뺀 표시를 비운다.
  useEffect(() => setRemoved(new Set()), [data]);

  /** 지웠으면 true. 이미 없는 기억(404)도 지운 것으로 본다. */
  const remove = useCallback(
    async (id: number) => {
      if (!token || busy.current) return false;
      busy.current = true;
      setRemoving(id);
      setErrors(({ [id]: _, ...rest }) => rest);
      try {
        await memoryApi.remove(token, id).catch((e) => {
          if (!(e instanceof ApiError && e.status === 404)) throw e;
        });
        setRemoved((s) => new Set(s).add(id));
        return true;
      } catch (e) {
        setErrors((x) => ({ ...x, [id]: e instanceof ApiError ? e.message : '지우지 못했어요. 다시 눌러 주세요.' }));
        return false;
      } finally {
        busy.current = false;
        setRemoving(null);
      }
    },
    [token],
  );

  const memories = useMemo(() => (data ? visibleMemories(data, removed) : null), [data, removed]);
  return { memories, loading, failed, reload, remove, removing, errors };
}
