import { AppError, UnknownBotError } from '../../core/errors.ts';
import { pageParams } from '../../infra/http/params.ts';
import { type Router, readJson } from '../../infra/http/router.ts';
import { openSse } from '../../infra/http/sse.ts';
import type { User } from '../accounts/service.ts';
import type { BotRegistry } from '../bots/registry.ts';
import type { Store } from '../messages/store.ts';
import { ASSISTANT_ID, type ChatService } from './service.ts';
import { toSse } from './sse.ts';

const MAX_MESSAGE_CHARS = 20_000;

/** 대화 경로: 비서·봇에게 보내기(SSE)와 메시지 목록 */
export function registerChatRoutes(
  router: Router<User>,
  deps: { scope: (user: User) => { chat: ChatService; store: Store; bots: BotRegistry } },
) {
  const { scope } = deps;

  /** 봇 대화를 SSE로 흘려보낸다. 이벤트: user → run → text·tool·task → done 또는 error → run. */
  async function streamChat(
    req: Parameters<typeof readJson>[0],
    res: Parameters<typeof openSse>[0],
    user: User,
    botId: string,
  ) {
    const { chat } = scope(user);
    try {
      chat.bot(botId);
    } catch (e) {
      if (e instanceof UnknownBotError) throw new AppError('not_found', 'not_found', '없는 봇이에요.');
      throw e;
    }
    const body = await readJson<{ text?: unknown } | null>(req);
    const text = body && typeof body === 'object' && typeof body.text === 'string' ? body.text.trim() : '';
    if (!text) throw new AppError('invalid', 'empty', '보낼 내용이 없어요.');
    if (text.length > MAX_MESSAGE_CHARS) throw new AppError('invalid', 'too_long', '메시지가 너무 길어요.');
    // 하루 한도를 다 썼으면 스트림을 열기 전에 JSON 오류(429 daily_limit)로 답한다.
    chat.admit();
    const send = openSse(res);
    // 앱 연결이 끊겨도 답은 끝까지 만들어 기록한다(send가 false를 돌려줄 뿐).
    await chat.send(
      text,
      (e) => {
        const { name, data } = toSse(e);
        send(name, data);
      },
      botId,
    );
    res.end();
  }

  function listMessages(url: URL, user: User, botId: string) {
    const { limit, before } = pageParams(url);
    return { messages: scope(user).store.listMessages(botId, limit, before) };
  }

  /** 비서에게 메시지를 보낸다(/v1/bots/assistant/chat과 같다). */
  router.post('/v1/chat', ({ req, res, user }) => streamChat(req, res, user, ASSISTANT_ID));
  router.get('/v1/messages', ({ url, user }) => listMessages(url, user, ASSISTANT_ID));

  router.post('/v1/bots/:id/chat', ({ req, res, params, user }) => streamChat(req, res, user, params.id));
  router.get('/v1/bots/:id/messages', ({ url, params, user }) => {
    if (!scope(user).bots.get(params.id)) throw new AppError('not_found', 'not_found', '없는 봇이에요.');
    return listMessages(url, user, params.id);
  });
}
