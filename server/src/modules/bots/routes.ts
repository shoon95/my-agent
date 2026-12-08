import { type Router, readJson } from '../../infra/http/router.ts';
import type { User } from '../accounts/service.ts';
import type { ConnectionStore } from '../connections/store.ts';
import type { Store } from '../messages/store.ts';
import type { Bot, BotInput, BotRegistry } from './registry.ts';

/** 봇 목록·만들기·고치기 경로. 봇과의 대화 경로는 chat에 있다. 응답의 connectionIds는 그 봇이 쓸 연결이다. */
export function registerBotRoutes(
  router: Router<User>,
  deps: { scope: (user: User) => { bots: BotRegistry; store: Store; connections: ConnectionStore } },
) {
  const { scope } = deps;
  const view = (user: User, bot: Bot) => ({
    ...bot,
    connectionIds: scope(user).connections.botConnectionIds(bot.id),
  });

  router.get('/v1/bots', ({ user }) => ({
    bots: scope(user)
      .bots.list()
      .map((b) => view(user, b)),
  }));

  /** 새 봇. 만들면 봇이 먼저 무슨 일을 맡을지 묻는 첫 메시지를 남긴다(온보딩). */
  router.post('/v1/bots', async ({ req, user }) => {
    const { bots, store } = scope(user);
    const bot = bots.create(await readJson<BotInput & { id?: string }>(req));
    store.addMessage(
      'assistant',
      `안녕하세요, ${bot.name}이에요. "${bot.description}" 일을 맡을게요.\n` +
        '자주 맡기실 일, 결과를 받고 싶은 형식, 꼭 지켜야 할 점을 알려 주시면 그대로 기억해 둘게요.',
      bot.id,
    );
    return { bot: view(user, bot) };
  });

  router.patch('/v1/bots/:id', async ({ req, params, user }) => ({
    bot: view(user, scope(user).bots.update(params.id, await readJson<BotInput>(req))),
  }));
}
