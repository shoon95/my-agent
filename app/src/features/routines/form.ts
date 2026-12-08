import type { Routine, RoutineInput, Schedule } from './api';

/**
 * 예약 만들기·고치기 폼이 들고 있는 값. 입력 칸은 모두 글자로 두고, 저장할 때 validateRoutine이 서버 모양으로 바꾼다.
 * date·endDate는 'YYYY-MM-DD', time은 'HH:MM'(기기 시간대). endDate는 비우면 끝나는 날 없음.
 */
export type RoutineDraft = {
  name: string;
  instruction: string;
  quiet: boolean;
  endDate: string;
  kind: Schedule['kind'];
  date: string;
  time: string;
  days: number[];
  every: string;
  unit: 'min' | 'hour';
};

export type DraftField = 'name' | 'instruction' | 'date' | 'time' | 'days' | 'every' | 'endDate';
export type DraftErrors = Partial<Record<DraftField, string>>;

/** 서버 상한(server/src/modules/routines/store.ts, schedule.ts) */
export const LIMITS = { name: 40, instruction: 2000, minMinutes: 15, maxMinutes: 7 * 24 * 60 } as const;

const pad = (n: number) => String(n).padStart(2, '0');
const dateText = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const timeText = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** "9:05", "09:05" → "09:05". 틀리면 null */
export function normalizeTime(s: string): string | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return `${pad(Number(m[1]))}:${m[2]}`;
}

/** 'YYYY-MM-DD'와 'HH:MM'을 기기 시간대의 밀리초로. 없는 날짜(2월 30일)면 null */
export function localMs(date: string, time: string): number | null {
  const d = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(date.trim());
  const t = normalizeTime(time);
  if (!d || !t) return null;
  const [y, mo, day] = [Number(d[1]), Number(d[2]), Number(d[3])];
  const at = new Date(y, mo - 1, day, Number(t.slice(0, 2)), Number(t.slice(3)));
  return at.getFullYear() === y && at.getMonth() === mo - 1 && at.getDate() === day ? at.getTime() : null;
}

/** 새 예약의 처음 값: 매일 09:00, 요일은 평일, 한 번이면 내일 */
export function emptyDraft(now: number): RoutineDraft {
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  return { name: '', instruction: '', quiet: false, endDate: '', kind: 'daily', date: dateText(tomorrow), time: '09:00', days: [1, 2, 3, 4, 5], every: '1', unit: 'hour' };
}

/** 저장된 예약을 폼 값으로. 일정 종류가 쓰지 않는 칸은 처음 값으로 둔다. */
export function draftFromRoutine(r: Routine, now: number): RoutineDraft {
  const d = { ...emptyDraft(now), name: r.name, instruction: r.instruction, quiet: r.quiet, kind: r.schedule.kind };
  if (r.endAt !== null) d.endDate = dateText(new Date(r.endAt));
  const s = r.schedule;
  if (s.kind === 'once') Object.assign(d, { date: dateText(new Date(s.at)), time: timeText(new Date(s.at)) });
  if (s.kind === 'daily' || s.kind === 'weekly') d.time = s.time;
  if (s.kind === 'weekly') d.days = [...s.days];
  if (s.kind === 'interval') {
    const hours = s.minutes % 60 === 0;
    Object.assign(d, { every: String(hours ? s.minutes / 60 : s.minutes), unit: hours ? 'hour' : 'min' });
  }
  return d;
}

function scheduleOf(d: RoutineDraft, now: number, errors: DraftErrors): Schedule | null {
  const time = normalizeTime(d.time);
  if (d.kind !== 'interval' && !time) errors.time = '시각은 00:00~23:59로 적어 주세요.';
  if (d.kind === 'once') {
    const at = time ? localMs(d.date, time) : null;
    if (time && at === null) errors.date = '날짜는 2026-12-31처럼 적어 주세요.';
    else if (at !== null && at <= now) errors.date = '지금보다 뒤의 때를 골라 주세요.';
    return at !== null && at > now ? { kind: 'once', at } : null;
  }
  if (d.kind === 'daily') return time ? { kind: 'daily', time } : null;
  if (d.kind === 'weekly') {
    if (!d.days.length) errors.days = '요일을 하나 이상 골라 주세요.';
    return time && d.days.length ? { kind: 'weekly', days: [...d.days].sort((a, b) => a - b), time } : null;
  }
  const n = /^\d+$/.test(d.every.trim()) ? Number(d.every) : NaN;
  const minutes = d.unit === 'hour' ? n * 60 : n;
  if (!(minutes >= LIMITS.minMinutes && minutes <= LIMITS.maxMinutes)) {
    errors.every = '간격은 15분부터 7일(168시간)까지예요.';
    return null;
  }
  return { kind: 'interval', minutes };
}

const scheduleKey = (d: RoutineDraft) => JSON.stringify([d.kind, d.date, d.time, d.days, d.every, d.unit]);

/**
 * 폼 값을 검사해 서버에 보낼 항목으로 바꾼다. 틀린 칸마다 고칠 말을 돌려준다. 종료일은 그날 끝까지 돈다.
 * base(고치는 예약)를 주면 손대지 않은 일정·종료일은 저장된 값을 그대로 쓴다(이미 지난 한 번 실행도 이름은 고칠 수 있게).
 */
export function validateRoutine(
  d: RoutineDraft,
  now: number,
  base?: Routine,
): { ok: true; input: RoutineInput } | { ok: false; errors: DraftErrors } {
  const errors: DraftErrors = {};
  const name = d.name.trim();
  const instruction = d.instruction.trim();
  if (!name) errors.name = '이름을 적어 주세요.';
  else if ([...name].length > LIMITS.name) errors.name = `이름은 ${LIMITS.name}자까지예요.`;
  if (!instruction) errors.instruction = '무엇을 할지 적어 주세요.';
  else if ([...instruction].length > LIMITS.instruction) errors.instruction = `지시는 ${LIMITS.instruction}자까지예요.`;
  const was = base ? draftFromRoutine(base, now) : null;
  const schedule = base && was && scheduleKey(was) === scheduleKey(d) ? base.schedule : scheduleOf(d, now, errors);
  let endAt: number | null = null;
  if (base && was?.endDate === d.endDate.trim()) endAt = base.endAt;
  else if (d.endDate.trim()) {
    const start = localMs(d.endDate, '00:00');
    endAt = start === null ? null : new Date(start).setHours(23, 59, 59, 999);
    if (endAt === null) errors.endDate = '종료일은 2026-12-31처럼 적어 주세요.';
    else if (endAt <= now) errors.endDate = '종료일은 오늘이나 그 뒤여야 해요.';
  }
  if (!schedule || Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, input: { name, instruction, schedule, quiet: d.quiet, endAt } };
}

/** 고칠 때 보낼 항목: 바뀐 것만. 일정을 보내면 서버가 다음 때를 다시 정하므로 그대로면 보내지 않는다. */
export function changedFields(r: Routine, input: RoutineInput): Partial<RoutineInput> {
  const out: Partial<RoutineInput> = {};
  if (input.name !== r.name) out.name = input.name;
  if (input.instruction !== r.instruction) out.instruction = input.instruction;
  if (input.quiet !== r.quiet) out.quiet = input.quiet;
  if (input.endAt !== r.endAt) out.endAt = input.endAt;
  if (JSON.stringify(input.schedule) !== JSON.stringify(r.schedule)) out.schedule = input.schedule;
  return out;
}
