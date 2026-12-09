import { AppError } from '../../core/errors.ts';
import { type Router, readJson } from '../../infra/http/router.ts';
import type { User } from '../accounts/service.ts';
import type { SkillStore } from './store.ts';

/** 스킬 경로. 남의 스킬·없는 스킬은 모두 404다. 목록에는 본문을 넣지 않는다. */
export function registerSkillRoutes(
  router: Router<User>,
  deps: { scope: (user: User) => { skills: SkillStore } },
) {
  const { scope } = deps;
  const skill = (user: User, id: string) => {
    const s = scope(user).skills.get(Number(id));
    if (!s) throw new AppError('not_found', 'not_found', '없는 스킬이에요.');
    return s;
  };

  router.get('/v1/skills', ({ user }) => ({ skills: scope(user).skills.list() }));
  router.get('/v1/skills/:id', ({ params, user }) => ({ skill: skill(user, params.id) }));
  /** 새 스킬 {name, description, body, botIds?} */
  router.post('/v1/skills', async ({ req, user }) => ({
    skill: scope(user).skills.create(await readJson(req)),
  }));
  /** {name?, description?, body?, botIds?}. botIds를 주면 켠 봇을 그 목록으로 바꾼다. */
  router.patch('/v1/skills/:id', async ({ req, params, user }) => ({
    skill: scope(user).skills.update(skill(user, params.id).id, await readJson(req)),
  }));
  router.delete('/v1/skills/:id', ({ params, user }) => {
    scope(user).skills.remove(skill(user, params.id).id);
    return { ok: true };
  });
}
