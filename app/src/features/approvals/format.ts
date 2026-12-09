import type { Handoff } from '../browser/api';
import type { LoginEntry } from '../logins/state';
import type { ApprovalStatus } from './api';
import type { ApprovalEntry } from './state';

/** 도구 이름을 사람이 읽는 말로. 모르는 도구는 이름 그대로 보인다. */
const TOOL_LABELS: Record<string, string> = {
  Write: '파일 쓰기', Edit: '파일 고치기', Read: '파일 읽기', Glob: '파일 찾기', Grep: '파일 안에서 찾기', Bash: '명령 실행',
  WebSearch: '웹 검색', WebFetch: '웹 페이지 읽기',
  mcp__routines__routine_list: '루틴 보기', mcp__routines__routine_create: '루틴 만들기',
  mcp__routines__routine_update: '루틴 바꾸기', mcp__routines__routine_delete: '루틴 지우기',
};

export function toolLabel(tool: string): string {
  return TOOL_LABELS[tool] ?? tool;
}

/** 자주 나오는 입력 이름. 값은 바꾸지 않고 그대로 보인다. */
const KEY_LABELS: Record<string, string> = {
  file_path: '파일', content: '내용', old_string: '바꿀 부분', new_string: '새 내용', command: '명령', url: '주소',
  query: '검색어', name: '이름', prompt: '지시', schedule: '일정', enabled: '켜기', botId: '맡을 봇', id: '번호',
};

export type InputLine = { key: string; label: string; value: string };

/** 도구 입력을 "이름: 값" 줄로 바꾼다. 글은 그대로, 숫자·참거짓은 글자로, 목록·묶음은 들여 쓴 JSON으로 보인다. */
export function inputLines(input: unknown): InputLine[] {
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    return Object.entries(input as Record<string, unknown>).map(([key, v]) => ({ key, label: KEY_LABELS[key] ?? key, value: show(v) }));
  }
  if (input === null || input === undefined) return [];
  return [{ key: '', label: '입력', value: show(input) }];
}

function show(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v === null || v === undefined) return '없음';
  if (typeof v === 'boolean') return v ? '예' : '아니요';
  if (typeof v === 'object') return JSON.stringify(v, null, 2);
  return String(v);
}

/** 만료까지 남은 시간. 지났으면 null */
export function timeLeft(expiresAt: number, now: number): string | null {
  const ms = expiresAt - now;
  if (ms <= 0) return null;
  const min = Math.ceil(ms / 60_000);
  if (min <= 1) return '1분 안에 만료돼요';
  if (min < 60) return `${min}분 남았어요`;
  const h = Math.floor(min / 60);
  return min % 60 ? `${h}시간 ${min % 60}분 남았어요` : `${h}시간 남았어요`;
}

export const STATUS_LABEL: Record<ApprovalStatus, string> = {
  pending: '기다리는 중',
  approved: '승인함',
  denied: '거절함',
  expired: '만료됨',
};

/** 라우트 값(approvals?id=12)을 승인 id로. 숫자가 아니면 null */
export function parseFocusId(raw: string | string[] | undefined): number | null {
  const v = Array.isArray(raw) ? raw[0] : raw;
  if (!v || !/^\d+$/.test(v)) return null;
  const n = Number(v);
  return n > 0 && Number.isSafeInteger(n) ? n : null;
}

export type ApprovalRow =
  | { kind: 'header'; key: string; title: string }
  | { kind: 'empty'; key: string; text: string }
  | { kind: 'item'; key: string; approval: ApprovalEntry }
  | { kind: 'login'; key: string; request: LoginEntry }
  | { kind: 'handoff'; key: string; handoff: Handoff };

/**
 * 승인 화면 목록: (있으면) 브라우저 도움 요청, 로그인 요청, 기다리는 요청, 지난 요청 순서. 비어 있으면 안내 줄을, 읽는 중이면 읽는 중이라고 넣는다.
 * 브라우저 도움·로그인 요청은 있을 때만 절을 보인다.
 */
export function approvalRows(
  pending: ApprovalEntry[],
  settled: ApprovalEntry[],
  loading: boolean,
  logins: LoginEntry[] = [],
  handoffs: Handoff[] = [],
): ApprovalRow[] {
  const item = (a: ApprovalEntry): ApprovalRow => ({ kind: 'item', key: `a-${a.id}`, approval: a });
  const empty = (key: string, text: string): ApprovalRow[] => [{ kind: 'empty', key, text: loading ? '불러오는 중이에요.' : text }];
  const login = (r: LoginEntry): ApprovalRow => ({ kind: 'login', key: `l-${r.id}`, request: r });
  const handoff = (h: Handoff): ApprovalRow => ({ kind: 'handoff', key: `b-${h.id}`, handoff: h });
  return [
    ...(handoffs.length ? [{ kind: 'header', key: 'h-handoffs', title: '브라우저 도움 요청' } as ApprovalRow, ...handoffs.map(handoff)] : []),
    ...(logins.length ? [{ kind: 'header', key: 'h-logins', title: '로그인 요청' } as ApprovalRow, ...logins.map(login)] : []),
    { kind: 'header', key: 'h-pending', title: '기다리는 요청' },
    ...(pending.length
      ? pending.map(item)
      : empty('e-pending', '지금 승인할 일이 없어요. 봇이 파일을 쓰거나 루틴을 바꾸려 하면 여기에 떠요.')),
    { kind: 'header', key: 'h-settled', title: '지난 요청' },
    ...(settled.length ? settled.map(item) : empty('e-settled', '아직 지난 요청이 없어요.')),
  ];
}

/**
 * 라우트로 받은 승인을 목록에서 찾는다.
 * - none: 찾을 승인이 없다. waiting: 목록을 읽는 중이다. missing: 읽었는데 없다. found: index 줄에 있다.
 */
export type Focus = { kind: 'none' } | { kind: 'waiting' } | { kind: 'missing' } | { kind: 'found'; index: number };

export type FocusWhat = 'approval' | 'login' | 'handoff';

export function findFocus(rows: ApprovalRow[], id: number | null, loaded: boolean, what: FocusWhat = 'approval'): Focus {
  if (id === null) return { kind: 'none' };
  const index = rows.findIndex((r) => focusIdOf(r, what) === id);
  if (index >= 0) return { kind: 'found', index };
  return loaded ? { kind: 'missing' } : { kind: 'waiting' };
}

/** 이 줄이 what 종류일 때 그 id */
function focusIdOf(r: ApprovalRow, what: FocusWhat): number | null {
  if (what === 'login') return r.kind === 'login' ? r.request.id : null;
  if (what === 'handoff') return r.kind === 'handoff' ? r.handoff.id : null;
  return r.kind === 'item' ? r.approval.id : null;
}
