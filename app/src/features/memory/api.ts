import { request } from '@/shared/api/client';

/** 비서가 기억한 사실 하나(server/src/modules/memory/service.ts의 Memory) */
export type Memory = {
  id: number;
  content: string;
  /** profile, preference, schedule, project, relationship, other 중 하나 */
  category: string;
  createdAt: number;
  updatedAt: number;
};

export const memoryApi = {
  list: (token: string) => request<{ memories: Memory[] }>('/v1/memory', { token }),
  /** 없는 기억이면 404 not_found */
  remove: (token: string, id: number) => request<{ ok: true }>(`/v1/memory/${id}`, { method: 'DELETE', token }),
};
