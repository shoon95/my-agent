import { request } from '@/shared/api/client';

/** server/src/modules/workers/service.ts의 Worker. 토큰은 들어 있지 않다. */
export type Worker = {
  id: number;
  name: string;
  online: boolean;
  lastSeenAt: number | null;
  connectedAt: number | null;
  /** 작업자가 하트비트에 실어 보낸 정보(os, hostname, version 등) */
  info: Record<string, unknown> | null;
};

/** server/src/modules/projects/store.ts의 Project */
export type Project = { id: number; name: string; repo: string; rules: string; workerIds: number[]; createdAt: number; updatedAt: number };
export type ProjectInput = { name: string; repo: string; rules: string; workerIds: number[] };

export const devApi = {
  workers: (token: string) => request<{ workers: Worker[] }>('/v1/workers', { token }),
  /** 응답의 token(wk_...)은 이때만 온다. 오류: 400 bad_name, 409 name_taken·worker_limit */
  createWorker: (token: string, name: string) => request<{ worker: Worker; token: string }>('/v1/workers', { method: 'POST', body: { name }, token }),
  renameWorker: (token: string, id: number, name: string) => request<{ worker: Worker }>(`/v1/workers/${id}`, { method: 'PATCH', body: { name }, token }),
  removeWorker: (token: string, id: number) => request<{ ok: true }>(`/v1/workers/${id}`, { method: 'DELETE', token }),
  /** 예전 토큰은 바로 무효가 된다. */
  rotateToken: (token: string, id: number) => request<{ token: string }>(`/v1/workers/${id}/token`, { method: 'POST', token }),

  projects: (token: string) => request<{ projects: Project[] }>('/v1/projects', { token }),
  /** 오류: 400 bad_name·bad_repo·bad_rules·unknown_worker, 409 name_taken·project_limit */
  createProject: (token: string, body: ProjectInput) => request<{ project: Project }>('/v1/projects', { method: 'POST', body, token }),
  updateProject: (token: string, id: number, body: ProjectInput) => request<{ project: Project }>(`/v1/projects/${id}`, { method: 'PATCH', body, token }),
  removeProject: (token: string, id: number) => request<{ ok: true }>(`/v1/projects/${id}`, { method: 'DELETE', token }),
};
