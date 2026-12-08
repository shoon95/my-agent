import type { Db } from '../../infra/db.ts';
import { type Router, readJson } from '../../infra/http/router.ts';
import type { User } from '../accounts/service.ts';
import { getSettings, updateSettings } from './service.ts';

/** 회원 설정 경로 */
export function registerSettingsRoutes(router: Router<User>, deps: { db: Db }) {
  const { db } = deps;

  /** 회원 설정 {quietStart, quietEnd, dailyProactiveMax}. 저장한 적이 없으면 기본값이다. */
  router.get('/v1/settings', ({ user }) => ({ settings: getSettings(db, user.id) }));
  /** 준 항목만 바꾼다. 틀리면 400 bad_settings. */
  router.patch('/v1/settings', async ({ req, user }) => ({
    settings: updateSettings(db, user.id, await readJson(req)),
  }));
}
