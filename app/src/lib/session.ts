/**
 * 저장해 둔 세션 토큰으로 내 정보를 못 받았을 때 토큰을 지울지.
 * 세션이 끝난 경우(401)만 지우고, 서버에 못 닿는 경우(오프라인 등)는 남겨서 로그인 상태를 유지한다.
 */
export function shouldDropToken(err: unknown): boolean {
  return !!err && typeof err === 'object' && 'status' in err && (err as { status: unknown }).status === 401;
}

/** 온보딩 여부·비서 얼굴 색은 회원마다 따로 저장한다(같은 기기에서 다른 회원이 로그인해도 섞이지 않게). */
export const userKey = (name: 'onboarded' | 'assistant_avatar', userId: number) => `${name}_${userId}`;
