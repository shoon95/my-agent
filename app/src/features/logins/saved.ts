import { formatWhen } from '../../shared/format.ts';
import type { LoginRequest, LoginRequestStatus, SavedLogin } from './api';

/** 저장 방식을 사람이 읽는 말로 */
export const SAVE_LABEL: Record<SavedLogin['save'], string> = {
  none: '저장 안 함',
  session: '로그인 상태만 기억',
  password: '비밀번호도 저장',
};

/** 목록·상세에 보일 상태 한 줄. 멈췄으면 strong(빨간 글)으로 보인다. */
export function savedState(l: Pick<SavedLogin, 'failures' | 'blocked'>): { text: string; strong: boolean } | null {
  if (l.blocked) return { text: '멈춤 · 연속 실패', strong: true };
  if (l.failures > 0) return { text: `연속 실패 ${l.failures}번`, strong: false };
  return null;
}

export function lastUsedText(l: Pick<SavedLogin, 'lastUsedAt'>, now: number): string {
  return l.lastUsedAt ? `${formatWhen(l.lastUsedAt, now)}에 사용` : '아직 쓰지 않음';
}

const RESULT: Record<LoginRequestStatus, string> = {
  pending: '기다리는 중',
  answered: '넣는 중',
  succeeded: '성공',
  failed: '실패',
  denied: '거절함',
  expired: '만료됨',
};

/** 사용 기록 한 줄: 언제 · 종류 · 결과 */
export function historyLine(r: Pick<LoginRequest, 'kind' | 'status' | 'createdAt'>, now: number) {
  return { when: formatWhen(r.createdAt, now), what: r.kind === 'code' ? '인증 코드' : '로그인', result: RESULT[r.status], failed: r.status === 'failed' };
}

/**
 * 지우기 응답이 온 뒤 할 일. 못 지웠으면 오류를 보인다.
 * - 상세 화면이 열려 있고 보이는 중: 뒤로 간다.
 * - 열려 있지만 다른 화면에 가려짐: 뒤로 가지 않고(가린 화면이 닫힌다) 지운 결과를 화면에 반영한다(refresh).
 * - 이미 닫힘(응답 전에 목록으로 돌아감): 아무것도 하지 않는다. 다시 뒤로 가면 목록 앞 화면까지 밀려난다.
 */
export function afterRemove(removed: boolean, open: boolean, focused: boolean): 'back' | 'refresh' | 'stay' | 'error' {
  if (!removed) return 'error';
  if (!open) return 'stay';
  return focused ? 'back' : 'refresh';
}
