import { formatWhen } from '../../shared/format.ts';
import type { DeviceSession } from './api';

export type DeviceRow = { key: string; name: string; current: boolean; detail: string };

/** 기기 목록 줄: 이 기기를 맨 위에, 나머지는 최근에 쓴 것부터 */
export function deviceRows(sessions: DeviceSession[], now: number): DeviceRow[] {
  return sessions
    .map((s, i) => ({ s, i, current: s.current === true }))
    .sort((a, b) => Number(b.current) - Number(a.current) || b.s.lastUsedAt - a.s.lastUsedAt || a.i - b.i)
    .map(({ s, i, current }) => ({
      key: `${i}-${s.createdAt}`,
      name: s.device.trim() || '이름 없는 기기',
      current,
      detail: [
        current ? '지금 쓰는 중' : `마지막 사용 ${formatWhen(s.lastUsedAt, now)}`,
        `처음 로그인 ${formatWhen(s.createdAt, now)}`,
      ].join(' · '),
    }));
}
