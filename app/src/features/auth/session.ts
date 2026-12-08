import type { User } from './api';

/**
 * 저장해 둔 세션 토큰으로 내 정보를 못 받았을 때 토큰을 지울지.
 * 세션이 끝난 경우(401)만 지우고, 서버에 못 닿는 경우(오프라인 등)는 남겨서 로그인 상태를 유지한다.
 */
export function shouldDropToken(err: unknown): boolean {
  return !!err && typeof err === 'object' && 'status' in err && (err as { status: unknown }).status === 401;
}

/** 온보딩 여부·비서 얼굴 색은 회원마다 따로 저장한다(같은 기기에서 다른 회원이 로그인해도 섞이지 않게). */
export const userKey = (name: 'onboarded' | 'assistant_avatar', userId: number) => `${name}_${userId}`;

/**
 * 마지막으로 로그인한 회원 정보(저장소의 JSON)를 읽는다. 오프라인으로 앱을 열 때 회원별 설정을 찾는 데 쓴다.
 * 모양이 맞지 않으면 null.
 */
export function parseSavedUser(raw: string | null): User | null {
  if (!raw) return null;
  try {
    const u = JSON.parse(raw) as Partial<User> | null;
    if (!u || typeof u.id !== 'number' || typeof u.email !== 'string' || typeof u.name !== 'string') return null;
    return { id: u.id, email: u.email, name: u.name };
  } catch {
    return null;
  }
}

/**
 * 로그아웃 때 세션이 아직 유효할 때 서버 정리를 차례로 한다(푸시 해제 → 로그아웃).
 * 한 단계가 실패해도 다음 단계는 하고, 오류를 던지지 않는다. 기기의 세션은 이 함수가 끝난 뒤 지운다.
 */
export async function endServerSession(
  token: string | null,
  steps: ((token: string) => Promise<unknown>)[],
): Promise<void> {
  if (!token) return;
  for (const step of steps) await step(token).catch(() => {});
}
