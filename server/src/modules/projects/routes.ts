import { AppError } from '../../core/errors.ts';
import { type Router, readJson } from '../../infra/http/router.ts';
import type { User } from '../accounts/service.ts';
import type { ProjectStore } from './store.ts';

/** 프로젝트 경로. 남의 프로젝트·없는 프로젝트는 모두 404다. */
export function registerProjectRoutes(
  router: Router<User>,
  deps: { scope: (user: User) => { projects: ProjectStore } },
) {
  const { scope } = deps;
  const project = (user: User, id: string) => {
    const p = scope(user).projects.get(Number(id));
    if (!p) throw new AppError('not_found', 'not_found', '없는 프로젝트예요.');
    return p;
  };

  router.get('/v1/projects', ({ user }) => ({ projects: scope(user).projects.list() }));
  /** 새 프로젝트 {name, repo, rules?, workerIds?} */
  router.post('/v1/projects', async ({ req, user }) => ({
    project: scope(user).projects.create(await readJson(req)),
  }));
  /** {name?, repo?, rules?, workerIds?}. workerIds를 주면 맡을 컴퓨터를 그 목록으로 바꾼다. */
  router.patch('/v1/projects/:id', async ({ req, params, user }) => ({
    project: scope(user).projects.update(project(user, params.id).id, await readJson(req)),
  }));
  router.delete('/v1/projects/:id', ({ params, user }) => {
    scope(user).projects.remove(project(user, params.id).id);
    return { ok: true };
  });
}
