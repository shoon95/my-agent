import { AppError } from '../../core/errors.ts';
import { type Router, readJson } from '../../infra/http/router.ts';
import { openSse } from '../../infra/http/sse.ts';
import type { User } from '../accounts/service.ts';
import { HEARTBEAT_SEC, type WorkerAuth, type Workers } from './service.ts';

/**
 * 작업자 경로. /v1/workers는 회원 세션으로, /v1/worker/*는 작업자 토큰(wk_...)으로만 연다.
 * 작업자 경로는 회원 로그인 없이 열고(라우터의 public) 핸들러가 작업자 토큰을 직접 확인한다.
 * 그래서 회원 세션 토큰으로 작업자 경로를, 작업자 토큰으로 회원 경로를 부르면 모두 401이다.
 */
export function registerWorkerRoutes(
  router: Router<User>,
  deps: { workers: Workers; pingMs: number; onReady?: (auth: WorkerAuth) => void },
) {
  const { workers, pingMs } = deps;
  const id = (user: User, raw: string) => {
    const w = workers.get(user.id, Number(raw));
    if (!w) throw new AppError('not_found', 'not_found', '없는 컴퓨터예요.');
    return w.id;
  };
  const worker = (authorization: string | undefined): WorkerAuth => {
    const auth = workers.authenticate(authorization);
    if (!auth) throw new AppError('unauthorized', 'unauthorized', '작업자 토큰이 맞지 않아요.');
    return auth;
  };

  router.get('/v1/workers', ({ user }) => ({ workers: workers.list(user.id) }));
  /** 새 컴퓨터 {name}. 응답의 token은 이때만 준다. */
  router.post('/v1/workers', async ({ req, user }) => workers.create(user.id, await readJson(req)));
  router.patch('/v1/workers/:id', async ({ req, params, user }) => ({
    worker: workers.rename(user.id, id(user, params.id), await readJson(req)),
  }));
  router.delete('/v1/workers/:id', ({ params, user }) => {
    workers.remove(user.id, id(user, params.id));
    return { ok: true };
  });
  /** 토큰 다시 만들기. 예전 토큰과 그 토큰으로 열린 연결은 바로 끊긴다. */
  router.post('/v1/workers/:id/token', ({ params, user }) => ({
    token: workers.rotate(user.id, id(user, params.id)),
  }));

  /**
   * 작업자 스트림. 연결되면 hello를 보내고 연결 유지 주석을 보낸다. 작업(job·job_cancel)도 이 스트림으로 내려보낸다.
   * hello가 먼저 가도록 연결 등록(connect)과 onReady(맡은 작업 다시 보내기, 대기 작업 배정)는 hello 뒤에 한다.
   */
  router.publicGet('/v1/worker/stream', ({ req, res }) => {
    const auth = worker(req.headers.authorization);
    const send = openSse(res);
    res.write('retry: 3000\n\n');
    send('hello', { workerId: auth.id, heartbeatSec: HEARTBEAT_SEC });
    const release = workers.connect(auth, { close: () => res.end(), send });
    deps.onReady?.(auth);
    const ping = setInterval(() => {
      if (!res.destroyed && !res.writableEnded) res.write(': ping\n\n');
    }, pingMs);
    res.on('close', () => {
      clearInterval(ping);
      release();
    });
  });
  /** 하트비트 {info?}. 스트림이 열려 있어도 30초마다 보낸다. */
  router.publicPost('/v1/worker/heartbeat', async ({ req }) => {
    const auth = worker(req.headers.authorization);
    return workers.heartbeat(auth, await readJson(req, 16_000));
  });
}
