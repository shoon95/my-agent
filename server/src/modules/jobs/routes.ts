import { AppError } from '../../core/errors.ts';
import { type Router, readJson } from '../../infra/http/router.ts';
import type { User } from '../accounts/service.ts';
import type { WorkerAuth, Workers } from '../workers/service.ts';
import type { Jobs } from './service.ts';

/**
 * 작업 경로. /v1/jobs는 회원 세션으로, /v1/worker/jobs/*는 작업자 토큰(wk_...)으로만 연다.
 * 남의 작업·없는 작업은 404, 이 작업자가 맡은 작업이 아니거나(다른 작업자로 넘어감) 끝난 작업이면 409다.
 */
export function registerJobRoutes(router: Router<User>, deps: { jobs: Jobs; workers: Workers }) {
  const { jobs, workers } = deps;
  const job = (user: User, raw: string) => {
    const j = jobs.get(user.id, Number(raw));
    if (!j) throw new AppError('not_found', 'not_found', '없는 작업이에요.');
    return j;
  };
  const worker = (authorization: string | undefined): WorkerAuth => {
    const auth = workers.authenticate(authorization);
    if (!auth) throw new AppError('unauthorized', 'unauthorized', '작업자 토큰이 맞지 않아요.');
    return auth;
  };

  /** 최근 작업부터. ?limit=1~100(기본 50) */
  router.get('/v1/jobs', ({ user, url }) => ({
    jobs: jobs.list(user.id, Number(url.searchParams.get('limit') ?? 50)),
  }));
  /** 작업 하나와 작업자별 시도 기록 */
  router.get('/v1/jobs/:id', ({ params, user }) => {
    const j = job(user, params.id);
    return { job: j, attempts: jobs.attempts(user.id, j.id) };
  });
  /** 작업 멈추기. 맡은 작업자에게 job_cancel을 보낸다. */
  router.post('/v1/jobs/:id/cancel', ({ params, user }) => ({
    job: jobs.cancel(user.id, job(user, params.id).id),
  }));

  /** {attempt} */
  router.publicPost('/v1/worker/jobs/:id/accept', async ({ req, params }) => {
    const auth = worker(req.headers.authorization);
    return jobs.accept(auth, Number(params.id), await readJson(req, 16_000));
  });
  /** {attempt, note?, sha?} */
  router.publicPost('/v1/worker/jobs/:id/progress', async ({ req, params }) => {
    const auth = worker(req.headers.authorization);
    return jobs.progress(auth, Number(params.id), await readJson(req, 16_000));
  });
  /** {attempt, summary, prUrl?, sha?} */
  router.publicPost('/v1/worker/jobs/:id/done', async ({ req, params }) => {
    const auth = worker(req.headers.authorization);
    return jobs.done(auth, Number(params.id), await readJson(req, 64_000));
  });
  /** {attempt, reason, sha?} */
  router.publicPost('/v1/worker/jobs/:id/fail', async ({ req, params }) => {
    const auth = worker(req.headers.authorization);
    return jobs.fail(auth, Number(params.id), await readJson(req, 16_000));
  });
}
