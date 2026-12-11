import type { Routine } from '../routines/api';
import { normalizeTime } from '../routines/form.ts';
import type { Settings } from './api';

export type SettingsDraft = { quietStart: string; quietEnd: string };
export type SettingsErrors = Partial<Record<keyof SettingsDraft, string>>;

export const settingsDraft = (s: Settings): SettingsDraft => ({ quietStart: s.quietStart, quietEnd: s.quietEnd });

/** 폼 값을 서버 모양으로. 틀린 칸마다 고칠 말을 돌려준다. */
export function validateSettings(d: SettingsDraft): { ok: true; settings: Settings } | { ok: false; errors: SettingsErrors } {
  const errors: SettingsErrors = {};
  const quietStart = normalizeTime(d.quietStart);
  const quietEnd = normalizeTime(d.quietEnd);
  if (!quietStart) errors.quietStart = '시각은 00:00~23:59로 적어 주세요.';
  if (!quietEnd) errors.quietEnd = '시각은 00:00~23:59로 적어 주세요.';
  if (!quietStart || !quietEnd) return { ok: false, errors };
  return { ok: true, settings: { quietStart, quietEnd } };
}

/** "23:00 ~ 다음 날 08:00", 시작과 끝이 같으면 "없음" */
export function describeQuiet(s: Settings): string {
  if (s.quietStart === s.quietEnd) return '없음';
  return `${s.quietStart} ~ ${s.quietStart > s.quietEnd ? '다음 날 ' : ''}${s.quietEnd}`;
}

/** 비서가 먼저 알려 주기에 쓰는 예약: 비서의 "알아서 확인"(check) 예약 */
export const assistantChecks = (routines: Routine[]) => routines.filter((r) => r.botId === 'assistant' && r.kind === 'check');

/** 하나라도 켜져 있으면 켜짐 */
export const checksOn = (routines: Routine[]) => routines.some((r) => r.enabled);
