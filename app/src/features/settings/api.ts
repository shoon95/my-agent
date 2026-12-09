import { request } from '@/shared/api/client';

/** 회원 설정(server/src/modules/settings/service.ts의 Settings). 시각은 서버 시간대의 벽시계 시각이다. */
export type Settings = {
  /** 조용한 시간 [시작, 끝). 둘이 같으면 조용한 시간이 없다. 시작이 끝보다 늦으면 밤을 넘는다. */
  quietStart: string;
  quietEnd: string;
  /** 하루에 루틴이 먼저 말을 걸 수 있는 횟수(0~50). 0이면 끈다. */
  dailyProactiveMax: number;
};

export const settingsApi = {
  get: (token: string) => request<{ settings: Settings }>('/v1/settings', { token }),
  /** 틀리면 400 bad_settings */
  update: (token: string, body: Partial<Settings>) => request<{ settings: Settings }>('/v1/settings', { method: 'PATCH', body, token }),
};
