import { pageParams } from '../../infra/http/params.ts';
import type { Router } from '../../infra/http/router.ts';
import type { User } from '../accounts/service.ts';
import type { TaskStatus, TaskStore } from './store.ts';

/** 할 일 경로 */
export function registerTaskRoutes(
  router: Router<User>,
  deps: { scope: (user: User) => { tasks: TaskStore } },
) {
  const { scope } = deps;

  /** 봇에게 맡긴 일. status로 거를 수 있다(running, waiting_approval, done, failed). */
  router.get('/v1/tasks', ({ url, user }) => {
    const status = url.searchParams.get('status') as TaskStatus | null;
    return {
      tasks: scope(user).tasks.list({ status: status ?? undefined, limit: pageParams(url).limit }),
    };
  });
}
