import { normalizeTime } from '../routines/form.ts';
import type { Settings } from './api';

export const MAX_DAILY = 50;

export type SettingsDraft = { quietStart: string; quietEnd: string; dailyProactiveMax: string };
export type SettingsErrors = Partial<Record<keyof SettingsDraft, string>>;

export const settingsDraft = (s: Settings): SettingsDraft => ({ ...s, dailyProactiveMax: String(s.dailyProactiveMax) });

/** 폼 값을 서버 모양으로. 틀린 칸마다 고칠 말을 돌려준다. */
export function validateSettings(d: SettingsDraft): { ok: true; settings: Settings } | { ok: false; errors: SettingsErrors } {
  const errors: SettingsErrors = {};
  const quietStart = normalizeTime(d.quietStart);
  const quietEnd = normalizeTime(d.quietEnd);
  const max = /^\d+$/.test(d.dailyProactiveMax.trim()) ? Number(d.dailyProactiveMax) : NaN;
  if (!quietStart) errors.quietStart = '시각은 00:00~23:59로 적어 주세요.';
  if (!quietEnd) errors.quietEnd = '시각은 00:00~23:59로 적어 주세요.';
  if (!(max >= 0 && max <= MAX_DAILY)) errors.dailyProactiveMax = `0부터 ${MAX_DAILY}까지 적어 주세요. 0이면 먼저 말을 걸지 않아요.`;
  if (!quietStart || !quietEnd || Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, settings: { quietStart, quietEnd, dailyProactiveMax: max } };
}

/** "23:00 ~ 다음 날 08:00", 시작과 끝이 같으면 "없음" */
export function describeQuiet(s: Settings): string {
  if (s.quietStart === s.quietEnd) return '없음';
  return `${s.quietStart} ~ ${s.quietStart > s.quietEnd ? '다음 날 ' : ''}${s.quietEnd}`;
}

export const describeDailyMax = (n: number) => (n === 0 ? '먼저 말 걸지 않음' : `하루 ${n}번까지`);
