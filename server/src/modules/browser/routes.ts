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
   * 넘겨받기가 끝나면 end: { handoff }를 보내고 닫는다. 같은 넘겨받기에 화면을 새로 열면 앞의 연결도 end(그때 handoff는 active)를 받고 닫힌다.
   * 잡기 전이면 409 not_active, 이미 끝났으면 409 already_decided(입력·돌려주기와 같다).
   * 앱이 느려 쓰기가 밀리면 그동안의 프레임은 가장 최신 것 하나만 두었다가 drain 뒤에 보낸다
   * (늦은 화면보다 최신 화면, 화면이 더 바뀌지 않아도 마지막 화면은 앱에 닿게).
   */
  router.get('/v1/browser/handoffs/:id/screen', async ({ req, res, params, user }) => {
    const { handoffs } = scope(user);
    const h = handoffs.active(id(params));
    const send = openSse(res);
    const removeChannel = channels.add(req.headers.authorization, res);
    const ping = setInterval(() => {
      if (!res.destroyed && !res.writableEnded) res.write(': ping\n\n');
    }, pingMs);
    let stop: (() => Promise<void>) | undefined;
    // 화면을 여는 동안 연결이 닫히면(끊김, 로그아웃·서버 종료의 res.end) close가 stop보다 먼저 지나가므로 표시해 둔다.
    let closed = false;
    res.on('close', () => {
      closed = true;
      clearInterval(ping);
      removeChannel();
      void stop?.();
    });
    const frame = latestFrame(res, (f) => send('frame', f));
    stop = await handoffs.screen(h.id, {
      frame: (f) => frame({ ...f, at: Date.now() }),
      end: (handoff) => {
        send('end', { handoff });
        res.end();
      },
    });
    if (closed || res.destroyed || res.writableEnded) void stop();
  });
}

/** 화면 프레임을 보내는 쪽에서 본 응답(쓰기 밀림과 drain) */
export type FrameSink = {
  readonly writableNeedDrain: boolean;
  readonly destroyed: boolean;
  readonly writableEnded: boolean;
  once(event: 'drain', fn: () => void): unknown;
};

/**
 * 쓰기가 밀리지 않으면 바로 보내고, 밀린 동안에는 가장 최신 프레임 하나만 두었다가 drain 뒤에 보낸다.
 * 화면이 더 바뀌지 않아도(새 프레임이 없어도) 마지막 화면은 앱에 닿는다.
 */
export function latestFrame<F>(res: FrameSink, send: (f: F) => void): (f: F) => void {
  let latest: F | undefined;
  const flush = () => {
    const f = latest;
    latest = undefined;
    if (f !== undefined && !res.destroyed && !res.writableEnded) send(f);
  };
  return (f) => {
    if (!res.writableNeedDrain && latest === undefined) return send(f);
    if (latest === undefined) res.once('drain', flush);
    latest = f;
  };
}
