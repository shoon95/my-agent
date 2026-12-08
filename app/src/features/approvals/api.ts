import { request } from '@/shared/api/client';

export type ApprovalStatus = 'pending' | 'approved' | 'denied' | 'expired';

/** 봇이 도구를 쓰기 전에 받는 승인 한 건(server/src/modules/approvals/service.ts의 Approval) */
export type Approval = {
  id: number;
  runId: number;
  /** 도구를 쓰려는 봇(일을 맡은 봇이면 그 봇) */
  botId: string;
  tool: string;
  input: unknown;
  reason: string;
  status: ApprovalStatus;
  createdAt: number;
  expiresAt: number;
  decidedAt: number | null;
};

export type Decision = 'approve' | 'deny';

export const approvalsApi = {
  list: (token: string, opts: { status?: ApprovalStatus; limit?: number } = {}) => {
    const q = new URLSearchParams();
    if (opts.status) q.set('status', opts.status);
    if (opts.limit) q.set('limit', String(opts.limit));
    return request<{ approvals: Approval[] }>(`/v1/approvals?${q}`, { token });
  },
  /** 이미 정해졌거나 만료된 요청이면 409(already_decided), 없는 요청이면 404 */
  decide: (token: string, id: number, decision: Decision) =>
    request<{ approval: Approval }>(`/v1/approvals/${id}`, { method: 'POST', body: { decision }, token }),
};
