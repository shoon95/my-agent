import type { Config } from '../../infra/config.ts';
import type { Router } from '../../infra/http/router.ts';
import type { User } from '../accounts/service.ts';
import type { Store } from '../messages/store.ts';
import { periodStarts } from './period.ts';

/** 사용량 경로 */
export function registerUsageRoutes(
  router: Router<User>,
  deps: { scope: (user: User) => { store: Store }; config: Pick<Config, 'timezone'> },
) {
  const { scope, config } = deps;

  /** 오늘·이번 달 사용량(설정 시간대 TZ_NAME 기준). 구독으로 쓰면 costUsd는 API 요금으로 환산한 값이다. */
  router.get('/v1/usage', ({ user }) => {
    const { store } = scope(user);
    const { day, month } = periodStarts(Date.now(), config.timezone);
    return { today: store.usageSince(day), month: store.usageSince(month) };
  });
}
