import type { Bot } from '@/features/bots/api';
import { request } from '@/shared/api/client';

/**
 * server/src/modules/github/routes.ts의 info 응답. 토큰 값은 오지 않는다.
 * hint는 보관함(server/src/modules/vault/service.ts)이 긴 값일 때만 남기는 끝 4자다.
 */
export type GithubInfo = { token: { set: boolean; hint: string | null } };

/** server/src/modules/routines/store.ts의 Routine 가운데 이 화면이 쓰는 것만 */
export type TemplateRoutine = { id: number; name: string; enabled: boolean };

/** server/src/modules/github/template.ts의 createPrBot 결과. webhookSkipped: 서버 보관함이 없어 PR 웹훅 루틴을 만들지 않았다. */
export type PrDigestResult = { bot: Bot; routines: TemplateRoutine[]; webhookSkipped: boolean };

export const githubApi = {
  info: (token: string) => request<GithubInfo>('/v1/github', { token }),
  /** 오류: 400 bad_token(공백 없는 255자 이하가 아님), 503 secrets_unavailable(서버에 SECRETS_KEY 없음) */
  setToken: (token: string, value: string) => request<GithubInfo>('/v1/github/token', { method: 'PUT', body: { token: value }, token }),
  /** 없어도 오류 없이 지금 상태를 돌려준다. */
  removeToken: (token: string) => request<GithubInfo>('/v1/github/token', { method: 'DELETE', token }),
  /** PR 정리 봇과 꺼 둔 루틴 두 개를 만든다. 오류: 409 exists(이미 있음), 409 too_many_routines(루틴 상한) */
  createPrDigest: (token: string) => request<PrDigestResult>('/v1/bot-templates/pr-digest', { method: 'POST', token }),
};
