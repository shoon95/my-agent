import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/features/auth/auth';
import { useServerEvents } from '@/features/chat/chat';
import { ApiError } from '@/shared/api/client';
import { useLoad, useReloadOnFocus } from '@/shared/useLoad';
import { devApi, type Job, type JobAttempt, type Project, type ProjectInput, type Worker } from './api';
import { type ProjectField, saveError, setWorkerOnline, upsertJob } from './form';

export type { Job, JobAttempt, Project, Worker };

const NO_LOGIN = () => Promise.reject(new Error('로그인 필요'));
type Failure<A> = { at: A; field: ProjectField | null; text: string };

/** 한 번에 하나만 하는 동작(저장, 지우기 등). 실패하면 error.at에 무엇을 하다 실패했는지 남기고 null을 돌려준다. */
function useAction<A extends string>() {
  const { token } = useAuth();
  const [busy, setBusy] = useState<A | null>(null);
  const [error, setError] = useState<Failure<A> | null>(null);
  async function run<T>(at: A, fn: (token: string) => Promise<T>, fallback: string): Promise<T | null> {
    if (!token || busy) return null;
    setBusy(at);
    setError(null);
    try {
      return await fn(token);
    } catch (e) {
      setError({ at, ...(e instanceof ApiError ? saveError(e.code, e.message) : { field: null, text: fallback }) });
      return null;
    } finally {
      setBusy(null);
    }
  }
  return { busy, error, run, clearError: useCallback(() => setError(null), []) };
}

type DevData = { workers: Worker[]; projects: Project[]; jobs: Job[] };

/**
 * 컴퓨터·프로젝트·최근 작업을 함께 읽는다. 다른 화면에서 돌아오면 다시 읽고,
 * 이벤트 채널의 job(작업 하나)·worker({id, online})는 읽은 목록에 바로 넣는다. 놓친 이벤트가 있으면(reset) 다시 읽는다.
 */
export function useDevData(opts: { jobs?: boolean } = {}) {
  const { token } = useAuth();
  // 작업 목록이 필요 없는 화면(컴퓨터·프로젝트 편집)은 작업을 읽지 않는다(그 읽기가 실패해도 화면이 멀쩡하게).
  const withJobs = opts.jobs ?? true;
  const load = useCallback(async (): Promise<DevData> => {
    if (!token) return NO_LOGIN();
    const [w, p, j] = await Promise.all([
      devApi.workers(token),
      devApi.projects(token),
      withJobs ? devApi.jobs(token) : Promise.resolve({ jobs: [] }),
    ]);
    return { workers: w.workers, projects: p.projects, jobs: j.jobs };
  }, [token, withJobs]);
  const l = useLoad(load);
  useReloadOnFocus(l.reload);
  const [live, setLive] = useState<DevData | null>(null);
  useEffect(() => setLive(l.data), [l.data]);
  useServerEvents({
    onReset: l.reload,
    onEvent: (name, data) => {
      if (name === 'job' && withJobs) setLive((d) => d && { ...d, jobs: upsertJob(d.jobs, data as Job) });
      else if (name === 'worker') setLive((d) => d && { ...d, workers: setWorkerOnline(d.workers, data as { id: number; online: boolean }, Date.now()) });
    },
  });
  return { data: live ?? l.data, loading: l.loading, failed: l.failed, reload: l.reload };
}

/** 새 컴퓨터 등록. 성공하면 컴퓨터와 한 번만 받는 작업자 토큰 */
export function useCreateWorker() {
  const a = useAction<'create'>();
  return { ...a, create: (name: string) => a.run('create', (t) => devApi.createWorker(t, name), '등록하지 못했어요. 다시 눌러 주세요.') };
}

/** 컴퓨터 하나: 목록에서 찾는다(하나만 읽는 경로가 없다). 이름 바꾸기(바꾸면 다시 읽는다), 토큰 다시 만들기, 지우기 */
export function useWorker(id: number) {
  const d = useDevData({ jobs: false });
  const a = useAction<'name' | 'token' | 'remove'>();
  const worker = d.data?.workers.find((w) => w.id === id) ?? null;
  const again = '다시 눌러 주세요.';
  return {
    ...d,
    ...a,
    worker,
    projects: d.data?.projects.filter((p) => p.workerIds.includes(id)) ?? [],
    missing: !!d.data && !worker,
    rename: async (name: string) => {
      const r = await a.run('name', (t) => devApi.renameWorker(t, id, name), `이름을 바꾸지 못했어요. ${again}`);
      if (r) d.reload();
      return !!r;
    },
    /** 새 토큰(한 번만 보인다). 실패하면 null */
    rotate: async () => (await a.run('token', (t) => devApi.rotateToken(t, id), `토큰을 만들지 못했어요. ${again}`))?.token ?? null,
    remove: async () => !!(await a.run('remove', (t) => devApi.removeWorker(t, id), `지우지 못했어요. ${again}`)),
  };
}

/** 프로젝트 추가(id 없음)·편집. 쓸 수 있는 컴퓨터를 고르려고 컴퓨터 목록도 읽는다. */
export function useProjectEdit(id: number | null) {
  const d = useDevData({ jobs: false });
  const a = useAction<'save' | 'remove'>();
  return {
    ...d,
    ...a,
    project: id === null ? null : (d.data?.projects.find((p) => p.id === id) ?? null),
    missing: id !== null && !!d.data && !d.data.projects.some((p) => p.id === id),
    save: async (input: ProjectInput) =>
      !!(await a.run(
        'save',
        (t) =>
          (id === null ? devApi.createProject(t, input) : devApi.updateProject(t, id, input)).catch((e: unknown) => {
            // 고른 컴퓨터가 그새 지워졌으면 목록을 다시 읽는다(화면은 남은 컴퓨터만 보이고 보낸다).
            if (e instanceof ApiError && e.code === 'unknown_worker') d.reload();
            throw e;
          }),
        '저장하지 못했어요. 다시 눌러 주세요.',
      )),
    remove: async () => id !== null && !!(await a.run('remove', (t) => devApi.removeProject(t, id), '지우지 못했어요. 다시 눌러 주세요.')),
  };
}

/** 작업 하나와 시도 기록. 이 작업의 이벤트가 오면 다시 읽는다. 이름을 보이려고 컴퓨터·프로젝트도 읽는다. */
export function useJob(id: number) {
  const { token } = useAuth();
  const load = useCallback(async () => {
    if (!token) return NO_LOGIN();
    const [j, w, p] = await Promise.all([devApi.job(token, id), devApi.workers(token), devApi.projects(token)]);
    return { ...j, workers: w.workers, projects: p.projects };
  }, [token, id]);
  const l = useLoad(load);
  useReloadOnFocus(l.reload);
  useServerEvents({
    onReset: l.reload,
    onEvent: (name, data) => {
      if (name === 'job' && (data as Job | null)?.id === id) l.reload();
    },
  });
  const a = useAction<'cancel'>();
  return {
    ...l,
    ...a,
    cancel: async () => {
      const r = await a.run('cancel', (t) => devApi.cancelJob(t, id), '멈추지 못했어요. 다시 눌러 주세요.');
      if (r) l.reload();
      return !!r;
    },
  };
}
