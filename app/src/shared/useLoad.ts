import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * 화면을 열 때와 load가 바뀔 때, reload를 부를 때 읽는다. 늦게 끝난 이전 읽기의 결과는 버리고,
 * 실패해도 이전에 읽은 data는 남긴다(화면이 "예전 값일 수 있어요"로 보인다).
 */
export function useLoad<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const seq = useRef(0);
  const reload = useCallback(() => {
    const n = ++seq.current;
    setLoading(true);
    setFailed(false);
    load().then(
      (d) => {
        if (n !== seq.current) return;
        setData(d);
        setLoading(false);
      },
      () => {
        if (n !== seq.current) return;
        setFailed(true);
        setLoading(false);
      },
    );
  }, [load]);
  useEffect(reload, [reload]);
  return { data, loading, failed, reload };
}

/** 다른 화면에서 돌아오면 다시 읽는다. 처음 열 때는 useLoad가 읽으니 건너뛴다. */
export function useReloadOnFocus(reload: () => void) {
  const first = useRef(true);
  useFocusEffect(
    useCallback(() => {
      if (first.current) first.current = false;
      else reload();
    }, [reload]),
  );
}
