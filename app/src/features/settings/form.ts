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

/**
 * 비서의 확인 예약이 없을 때 켜기로 새로 만드는 예약. 서버의 기본 예약(server/src/modules/routines/store.ts의
 * EXAMPLE_ROUTINES "알아서 확인")과 같은 이름·지시·간격이다.
 */
export const DEFAULT_CHECK = {
  botId: 'assistant',
  kind: 'check' as const,
  name: '알아서 확인',
  instruction:
    '새 소식(다른 봇과의 대화, 맡긴 일의 결과, 실패, 기다리는 승인)과 기억을 보고 지금 먼저 알려 줄 일이 있을 때만 짧게 말해 줘. 없으면 조용히 넘어가.',
  schedule: { kind: 'interval' as const, minutes: 15 },
  quiet: true,
  endAt: null,
};

/** 바꿀 예약: 이미 원하는 값인 예약은 건드리지 않는다(일부만 바뀐 뒤 다시 눌러도 남은 것만 보낸다). */
export const checksToChange = (routines: Routine[], enabled: boolean) => routines.filter((r) => r.enabled !== enabled);

/** 하나라도 켜져 있으면 켜짐 */
export const checksOn = (routines: Routine[]) => routines.some((r) => r.enabled);

/** 켜기·끄기 실패 안내. 예약 개수 한도(409 too_many_routines)면 다시 눌러도 안 되니 지울 곳을 알려 준다. */
export function proactiveError(code: string | null, enabled: boolean): string {
  if (code === 'too_many_routines') return '예약이 너무 많아 확인 예약을 만들 수 없어요. 예약 화면에서 쓰지 않는 예약을 지운 뒤 다시 켜 주세요.';
  return enabled ? '켜지 못했어요. 다시 시도해 주세요.' : '바꾸지 못했어요. 다시 시도해 주세요.';
}

/**
 * 확인 예약이 없어 보일 때 켜기: 서버 목록을 다시 읽어 있으면 그것을 쓰고, 정말 없을 때만 하나 만든다.
 * 앞서 만들기 응답만 놓쳤을 때 같은 예약이 둘 생기지 않게 한다.
 */
export async function findOrCreateCheck(
  list: () => Promise<Routine[]>,
  create: () => Promise<Routine>,
): Promise<{ routines: Routine[]; created: boolean }> {
  const found = assistantChecks(await list());
  return found.length ? { routines: found, created: false } : { routines: [await create()], created: true };
}
