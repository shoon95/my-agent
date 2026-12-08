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

export type Usage = { today: UsageTotals; month: UsageTotals };

export const usageApi = {
  /** 오늘·이번 달(서버 시간대 기준) */
  usage: (token: string) => request<Usage>('/v1/usage', { token }),
};
