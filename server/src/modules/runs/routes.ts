import type { Router } from '../../infra/http/router.ts';
import type { User } from '../accounts/service.ts';
import type { RunStore } from './store.ts';

/** 대화 실행 경로 */
export function registerRunRoutes(router: Router<User>, deps: { scope: (user: User) => { runs: RunStore } }) {
  const { scope } = deps;

  /** 기다리거나 도는 대화 실행(오래된 것부터) */
  router.get('/v1/runs', ({ user }) => ({ runs: scope(user).runs.listActive() }));
}
