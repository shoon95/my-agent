import { request } from '@/shared/api/client';

/** 루틴이 도는 때(server/src/modules/routines/schedule.ts의 Schedule). 시각은 서버 시간대의 벽시계 시각, days는 0=일요일 */
export type Schedule =
  | { kind: 'once'; at: number }
  | { kind: 'daily'; time: string }
  | { kind: 'weekly'; days: number[]; time: string }
  | { kind: 'interval'; minutes: number };

/**
 * task: 때가 되면 지시를 보낸다. check: 말할 게 있는지 먼저 판단하고 있을 때만 보낸다.
 * check는 새로 만들거나 그 종류로 바꿀 수 없고(400 bad_routine), 예전에 만든 다른 봇의 것만 보인다.
 */
export type RoutineKind = 'task' | 'check';

/** server/src/modules/routines/store.ts의 Routine */
export type Routine = {
  id: number;
  botId: string;
  name: string;
  kind: RoutineKind;
  instruction: string;
  schedule: Schedule;
  /** 알릴 것이 없으면 대화에 아무것도 남기지 않는다. */
  quiet: boolean;
  enabled: boolean;
  endAt: number | null;
  nextRunAt: number | null;
  lastRunAt: number | null;
  createdAt: number;
  updatedAt: number;
};

export type RoutineRunStatus = 'running' | 'done' | 'silent' | 'failed' | 'skipped';
export type RoutineRun = { id: number; routineId: number; runId: number | null; status: RoutineRunStatus; note: string | null; createdAt: number };

/** 만들기·고치기에 보내는 항목 */
export type RoutineInput = Pick<Routine, 'name' | 'instruction' | 'schedule' | 'quiet' | 'endAt'>;

export const routinesApi = {
  list: (token: string, botId?: string) =>
    request<{ routines: Routine[] }>(`/v1/routines${botId ? `?botId=${encodeURIComponent(botId)}` : ''}`, { token }),
  /** 봇마다 10개, 회원 전체 20개까지(넘으면 409 too_many_routines) */
  create: (token: string, body: RoutineInput & { botId: string }) =>
    request<{ routine: Routine }>('/v1/routines', { method: 'POST', body, token }),
  /** 준 항목만 바꾼다. 일정·켜기·끝나는 때가 바뀌면 서버가 다음 때를 다시 정한다(더 돌 일이 없으면 꺼진다). */
  update: (token: string, id: number, body: Partial<RoutineInput & { enabled: boolean }>) =>
    request<{ routine: Routine }>(`/v1/routines/${id}`, { method: 'PATCH', body, token }),
  remove: (token: string, id: number) => request<{ ok: true }>(`/v1/routines/${id}`, { method: 'DELETE', token }),
  /** 최근 실행 기록(새것부터 20개) */
  runs: (token: string, id: number) => request<{ runs: RoutineRun[] }>(`/v1/routines/${id}/runs`, { token }),
  /** 지금 한 번 돌린다. 이전 실행이 돌고 있으면 409 routine_running */
  runNow: (token: string, id: number) => request<{ run: RoutineRun }>(`/v1/routines/${id}/run`, { method: 'POST', token }),
};
