import { AppError } from '../../core/errors.ts';
import { type Router, readJson } from '../../infra/http/router.ts';
import { sessionHash, type User } from '../accounts/service.ts';
import { isExpoPushToken, type PushTokens } from './service.ts';

/** 이 기기의 푸시 토큰 등록·해제 경로 */
export function registerPushRoutes(router: Router<User>, deps: { pushTokens: PushTokens }) {
  const { pushTokens } = deps;

  /** 이 기기(세션)의 Expo 푸시 토큰을 등록한다. 세션마다 하나라 새로 등록하면 예전 것은 바뀐다. */
  router.put('/v1/push-token', async ({ req, user }) => {
    const body = await readJson<{ token?: unknown } | null>(req);
    const token = body && typeof body === 'object' ? body.token : undefined;
    if (!isExpoPushToken(token))
      throw new AppError('invalid', 'bad_push_token', 'Expo 푸시 토큰 형식이 아니에요.');
    pushTokens.register(user.id, sessionHash(req.headers.authorization) as string, token);
    return { ok: true };
  });
  /** 이 기기의 푸시 알림을 끈다. */
  router.delete('/v1/push-token', ({ req }) => {
    const hash = sessionHash(req.headers.authorization);
    if (hash) pushTokens.unregister(hash);
    return { ok: true };
  });
}
