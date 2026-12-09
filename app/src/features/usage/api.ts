import { request } from '@/shared/api/client';

/** 한 기간의 사용량(server/src/modules/messages/store.ts의 UsageTotals). costUsd는 API 요금으로 환산한 값이다. */
export type UsageTotals = {
  /** 모델을 부른 횟수(대화, 기억 정리, 도구 검토, 루틴 확인) */
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number;
};

/**
 * 오늘 사용 한도(server/src/modules/usage/limit.ts의 LimitStatus). 금액은 USD 요금 환산값이고,
 * 오늘은 서버 시간대 자정부터다. 한도를 다 쓰면 다음 자정(resetsAt)까지 대화·예약이 새로 시작하지 않는다.
 */
export type LimitStatus = {
  /** 하루 한도. null이면 한도가 없다. */
  dailyUsd: number | null;
  /** 관리자가 이 회원에게 따로 정한 값이면 true, 서버 기본값이면 false */
  custom: boolean;
  usedUsd: number;
  /** 남은 값(0 아래로 내려가지 않는다). 한도가 없으면 null */
  remainingUsd: number | null;
  /** 한도가 다시 열리는 시각(밀리초) */
  resetsAt: number;
  exceeded: boolean;
};

/** 관리자가 보는 구성원 한 명의 한도(server/src/modules/usage/limit.ts의 MemberLimit) */
export type MemberLimit = LimitStatus & { user: { id: number; email: string; name: string } };

/** 구성원 한도 목록(server/src/modules/usage/routes.ts의 GET /v1/admin/limits). defaultDailyUsd가 null이면 기본 한도가 없다. */
export type MemberLimits = { defaultDailyUsd: number | null; members: MemberLimit[] };

export type Usage = { today: UsageTotals; month: UsageTotals; limit: LimitStatus };

export const usageApi = {
  /** 오늘·이번 달(서버 시간대 기준)과 오늘 한도 */
  usage: (token: string) => request<Usage>('/v1/usage', { token }),
  /** 관리자(서버 설정 ADMIN_USER_IDS)인지. server/src/modules/accounts/routes.ts의 GET /v1/me */
  me: (token: string) => request<{ admin?: boolean }>('/v1/me', { token }),
  /** 관리자만. 아니면 403 admin_only */
  memberLimits: (token: string) => request<MemberLimits>('/v1/admin/limits', { token }),
  /** 관리자만. dailyUsd는 0~10000 또는 null(한도 없음). 틀리면 400 bad_limit */
  setLimit: (token: string, userId: number, dailyUsd: number | null) =>
    request<{ member: MemberLimit }>(`/v1/admin/users/${userId}/limit`, { method: 'PUT', body: { dailyUsd }, token }),
  /** 관리자만. 따로 정한 한도를 지우고 서버 기본값으로 되돌린다. */
  resetLimit: (token: string, userId: number) =>
    request<{ member: MemberLimit }>(`/v1/admin/users/${userId}/limit`, { method: 'DELETE', token }),
};
