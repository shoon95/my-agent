import { AppError } from '../../core/errors.ts';
import type { Router } from '../../infra/http/router.ts';
import type { User } from '../accounts/service.ts';
import type { MemoryService } from './service.ts';

/** 기억 경로 */
export function registerMemoryRoutes(
  router: Router<User>,
  deps: { scope: (user: User) => { memory: MemoryService } },
) {
  const { scope } = deps;

  /** 비서가 기억하는 사실. 앱에서 보고 지울 수 있다. */
  router.get('/v1/memory', ({ user }) => ({ memories: scope(user).memory.list() }));

  router.delete('/v1/memory/:id', ({ params, user }) => {
    if (!scope(user).memory.remove(Number(params.id))) {
      throw new AppError('not_found', 'not_found', '없는 기억이에요.');
    }
    return { ok: true };
  });
}
