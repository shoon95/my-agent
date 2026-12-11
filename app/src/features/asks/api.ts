import { request } from '@/shared/api/client';

/** 묻기 카드(server/src/modules/asks/store.ts의 Ask·AskOption·AskStatus가 원본). pending → answered 또는 expired. */
export type AskStatus = 'pending' | 'answered' | 'expired';

/** 버튼 하나. remember가 있으면 이 버튼을 고를 때 그 문장을 기억으로 남긴다(봇이 쓴 글). */
export type AskOption = { label: string; remember?: string };

export type Ask = {
  id: number;
  botId: string;
  /** 봇이 쓴 질문(300자까지). 봇의 말임을 밝혀 보인다. */
  question: string;
  options: AskOption[];
  status: AskStatus;
  /** 고른 버튼 번호(0부터). 답하기 전에는 null */
  answer: number | null;
  createdAt: number;
  /** 이때까지 답하지 않으면 expired */
  expiresAt: number;
  answeredAt: number | null;
};

/**
 * 경로는 server/src/modules/asks/routes.ts가 원본이다.
 * 답하기 오류: 404 not_found, 409 expired·already_answered, 400 bad_choice, 429 daily_limit(하루 한도).
 */
export const asksApi = {
  list: (token: string, opts: { status?: AskStatus; botId?: string } = {}) => {
    const q = new URLSearchParams();
    if (opts.status) q.set('status', opts.status);
    if (opts.botId) q.set('botId', opts.botId);
    const qs = q.toString();
    return request<{ asks: Ask[] }>(`/v1/asks${qs ? `?${qs}` : ''}`, { token });
  },
  /** 버튼 choice(0부터)를 고른다. 봇은 그 답을 사용자 메시지로 받아 이어서 일한다. */
  answer: (token: string, id: number, choice: number) =>
    request<{ ask: Ask }>(`/v1/asks/${id}`, { method: 'POST', token, body: { choice } }),
};
