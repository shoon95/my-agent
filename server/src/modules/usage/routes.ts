import { AppError } from '../../core/errors.ts';
import type { Config } from '../../infra/config.ts';
import { type Router, readJson } from '../../infra/http/router.ts';
import { isAdmin, type User } from '../accounts/service.ts';
import type { Store } from '../messages/store.ts';
import type { DailyLimits, MemberLimit } from './limit.ts';
import { periodStarts } from './period.ts';

/** 사용량과 하루 한도 경로 */
export function registerUsageRoutes(
  router: Router<User>,
  deps: {
    scope: (user: User) => { store: Store };
    config: Pick<Config, 'timezone' | 'adminUserIds' | 'dailyLimitUsd'>;
    limits: DailyLimits;
    members: { list(): User[]; user(id: number): User | undefined };
  },
) {
  const { scope, config, limits, members } = deps;

  /**
   * 오늘·이번 달 사용량(설정 시간대 TZ_NAME 기준)과 오늘 한도(limit: LimitStatus).
   * 구독으로 쓰면 costUsd는 API 요금으로 환산한 값이다.
   */
  router.get('/v1/usage', ({ user }) => {
    const { store } = scope(user);
    const { day, month } = periodStarts(Date.now(), config.timezone);
    return { today: store.usageSince(day), month: store.usageSince(month), limit: limits.status(user.id) };
  });

  /** 관리자가 아니면 403 admin_only */
  function admin(user: User): void {
    if (!isAdmin(user, config.adminUserIds))
      throw new AppError('forbidden', 'admin_only', '관리자만 할 수 있어요.');
  }

  /** 대상 회원. 없으면 404 */
  function member(id: string): User {
    const target = members.user(Number(id));
    if (!target) throw new AppError('not_found', 'not_found', '없는 회원이에요.');
    return target;
  }

  const row = (u: User): MemberLimit => ({
    user: { id: u.id, email: u.email, name: u.name },
    ...limits.status(u.id),
  });

  /** 관리자: 모든 구성원의 오늘 한도와 서버 기본값(defaultDailyUsd, 없으면 null) */
  router.get('/v1/admin/limits', ({ user }) => {
    admin(user);
    return { defaultDailyUsd: config.dailyLimitUsd ?? null, members: members.list().map(row) };
  });

  /** 관리자: 구성원 한도를 정한다 {dailyUsd: number | null}. null이면 그 회원은 한도가 없다. 틀리면 400 bad_limit. */
  router.put('/v1/admin/users/:id/limit', async ({ req, params, user }) => {
    admin(user);
    const target = member(params.id);
    limits.set(target.id, await readJson(req));
    return { member: row(target) };
  });

  /** 관리자: 따로 정한 한도를 지우고 서버 기본값으로 되돌린다. */
  router.delete('/v1/admin/users/:id/limit', ({ params, user }) => {
    admin(user);
    const target = member(params.id);
    limits.reset(target.id);
    return { member: row(target) };
  });
}
