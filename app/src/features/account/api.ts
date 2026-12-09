import { request } from '@/shared/api/client';

/** 로그인한 기기 하나. current는 지금 이 요청을 보낸 기기(서버가 아직 안 주면 없음). */
export type DeviceSession = { device: string; createdAt: number; lastUsedAt: number; current?: boolean };

/** 내 정보(server/src/modules/accounts/service.ts의 User)와 로그인한 기기 목록 */
export type Me = {
  user: { id: number; email: string; name: string; createdAt: number };
  sessions: DeviceSession[];
};

export const accountApi = {
  me: (token: string) => request<Me>('/v1/me', { token }),
};
