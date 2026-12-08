import { AppError } from '../../core/errors.ts';
import { type Router, readJson } from '../../infra/http/router.ts';
import { openSse, type SseChannels } from '../../infra/http/sse.ts';
import type { User } from '../accounts/service.ts';
import { HANDOFF_STATUSES, type HandoffService, type HandoffStatus } from './handoff.ts';

/**
 * 봇 브라우저 넘겨받기 경로(회원 본인 것만). 잡기(start) → 화면(screen)·입력(input) → 돌려주기(done).
 * 상태 변화는 이벤트 채널의 browser_handoff로도 알린다. 화면 프레임은 큰 이미지라 이벤트 채널에 섞지 않고 따로 흘린다.
 */
export function registerBrowserRoutes(
  router: Router<User>,
  deps: { scope: (user: User) => { handoffs: HandoffService }; channels: SseChannels; pingMs: number },
) {
  const { scope, channels, pingMs } = deps;
  const id = (params: Record<string, string>) => Number(params.id);

  /** 넘겨받기 목록(최근 것부터). status로 거를 수 있다. */
  router.get('/v1/browser/handoffs', ({ url, user }) => {
    const status = url.searchParams.get('status');
    if (status !== null && !(HANDOFF_STATUSES as readonly string[]).includes(status))
      throw new AppError('invalid', 'bad_status', `status는 ${HANDOFF_STATUSES.join(', ')} 중 하나예요.`);
    return { handoffs: scope(user).handoffs.list((status as HandoffStatus | null) ?? undefined) };
  });

  router.post('/v1/browser/handoffs/:id/start', ({ params, user }) => ({
    handoff: scope(user).handoffs.start(id(params)),
  }));

  /** 입력 한 번: { type: 'click', x, y } | { type: 'text', text } | { type: 'key', key } | { type: 'scroll', dy } */
  router.post('/v1/browser/handoffs/:id/input', async ({ req, params, user }) => {
    const body = await readJson<unknown>(req, 4096);
    return { handoff: await scope(user).handoffs.input(id(params), body) };
  });

  router.post('/v1/browser/handoffs/:id/done', ({ params, user }) => ({
    handoff: scope(user).handoffs.done(id(params)),
  }));

  router.post('/v1/browser/handoffs/:id/deny', ({ params, user }) => ({
    handoff: scope(user).handoffs.deny(id(params)),
  }));

  /**
   * 잡힌 넘겨받기의 화면(SSE). frame: { data(JPEG base64), width, height, at }는 화면이 바뀔 때만 온다.
   * 넘겨받기가 끝나면 end: { handoff }를 보내고 닫는다. 앱이 느려 쓰기가 밀리면 그동안의 프레임은 버린다(늦은 화면보다 최신 화면).
   */
  router.get('/v1/browser/handoffs/:id/screen', async ({ req, res, params, user }) => {
    const { handoffs } = scope(user);
    const h = handoffs.get(id(params));
    if (!h) throw new AppError('not_found', 'not_found', '없는 넘겨받기예요.');
    if (h.status !== 'active') throw new AppError('conflict', 'not_active', '먼저 넘겨받기를 시작해 주세요.');
    const send = openSse(res);
    const removeChannel = channels.add(req.headers.authorization, res);
    const ping = setInterval(() => {
      if (!res.destroyed && !res.writableEnded) res.write(': ping\n\n');
    }, pingMs);
    let stop: (() => Promise<void>) | undefined;
    res.on('close', () => {
      clearInterval(ping);
      removeChannel();
      void stop?.();
    });
    stop = await handoffs.screen(h.id, {
      frame: (f) => {
        if (!res.writableNeedDrain) send('frame', { ...f, at: Date.now() });
      },
      end: (handoff) => {
        send('end', { handoff });
        res.end();
      },
    });
    if (res.destroyed) void stop();
  });
}
