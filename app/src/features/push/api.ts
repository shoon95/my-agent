import { request } from '@/shared/api/client';

/** 이 기기(로그인 세션)의 푸시 토큰 등록·해제(server/src/modules/push/routes.ts) */
export const pushApi = {
  /** 세션마다 하나라 다시 등록하면 바뀐다. Expo 토큰 모양이 아니면 400(bad_push_token) */
  register: (session: string, pushToken: string) =>
    request<{ ok: true }>('/v1/push-token', { method: 'PUT', body: { token: pushToken }, token: session }),
  unregister: (session: string) => request<{ ok: true }>('/v1/push-token', { method: 'DELETE', token: session }),
};
