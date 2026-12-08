import type { Router } from '../../infra/http/router.ts';
import { openSse, type SseChannels } from '../../infra/http/sse.ts';
import type { User } from '../accounts/service.ts';
import type { EventHub } from './hub.ts';

/** 실시간 이벤트 채널 경로. pingMs는 연결 유지 간격이다. */
export function registerEventRoutes(
  router: Router<User>,
  deps: { scope: (user: User) => { events: EventHub }; channels: SseChannels; pingMs: number },
) {
  const { scope, channels, pingMs } = deps;

  /**
   * 이 회원의 실시간 이벤트(모든 봇의 대화 이벤트). 기기마다 한 연결을 열어 둔다.
   * Last-Event-ID로 다시 연결하면 놓친 이벤트를 먼저 보낸다. 놓친 것을 다 줄 수 없으면 reset을 보낸다
   * (앱은 메시지와 /v1/runs를 다시 읽는다).
   */
  router.get('/v1/events', ({ req, res, user }) => {
    const { events } = scope(user);
    const send = openSse(res);
    const removeChannel = channels.add(req.headers.authorization, res);
    res.write('retry: 3000\n\n');
    const header = req.headers['last-event-id'];
    const sub = events.subscribe(typeof header === 'string' && header ? header : undefined, (e) =>
      send(e.type, e.data, e.id),
    );
    if (sub.replay === 'reset') send('reset', {}, events.lastId);
    else for (const e of sub.replay) send(e.type, e.data, e.id);
    const ping = setInterval(() => {
      if (!res.destroyed && !res.writableEnded) res.write(': ping\n\n');
    }, pingMs);
    res.on('close', () => {
      clearInterval(ping);
      sub.unsubscribe();
      removeChannel();
    });
  });
}
