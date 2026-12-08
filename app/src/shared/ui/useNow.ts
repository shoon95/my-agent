import { useEffect, useState } from 'react';

/** 지금 시각. active인 동안 intervalMs마다 다시 그린다(남은 시간, "오후 3:05" 같은 표시용). */
export function useNow(active: boolean, intervalMs = 10_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [active, intervalMs]);
  return now;
}
