import { type Router, readJson } from '../../infra/http/router.ts';
import type { User } from '../accounts/service.ts';
import type { ConnectionStore } from '../connections/store.ts';
import type { Store } from '../messages/store.ts';
import type { RoutineStore } from '../routines/store.ts';
import { type Bot, type BotInput, type BotRegistry, botOptions } from './registry.ts';

/**
 * 봇 목록·만들기·고치기·복제 경로. 봇과의 대화 경로는 chat에 있다. now는 루틴이 쓰는 시계다.
 * 응답의 connectionIds는 그 봇이 쓸 연결이다. 복제한 봇은 연결을 가져오지 않는다.
 */
export function registerBotRoutes(
  router: Router<User>,
  deps: {
    scope: (user: User) => {
      bots: BotRegistry;
      store: Store;
      routines: RoutineStore;
      connections: ConnectionStore;
    };
    now: () => number;
  },
) {
  const { scope, now } = deps;
  const view = (user: User, bot: Bot) => ({
    ...bot,
    connectionIds: scope(user).connections.botConnectionIds(bot.id),
  });

  router.get('/v1/bots', ({ user }) => ({
    bots: scope(user)
      .bots.list()
      .map((b) => view(user, b)),
  }));

  /** 봇 편집 화면이 고를 수 있는 도구(기본 단계·floor 포함)와 모델 */
  router.get('/v1/bot-options', () => botOptions());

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

  /**
   * 봇 복제 {name?}. 설정을 복사하고, 그 봇의 루틴은 꺼진 채로 상한 안에서 넣을 수 있는 만큼 복사한다.
   * 봇·루틴·첫 메시지를 한 트랜잭션으로 넣어 중간에 실패하면 반쯤 만든 봇이 남지 않는다.
   */
  router.post('/v1/bots/:id/clone', async ({ req, params, user }) => {
    const body = await readJson<{ name?: unknown } | null>(req);
    const { bots, store, routines } = scope(user);
    const t = now();
    return store.transaction(() => {
      const bot = bots.clone(params.id, body && typeof body === 'object' ? body.name : undefined, t);
      const routinesCopied = routines.copyAll(params.id, bot.id, t);
      const from = bots.get(params.id)?.name ?? params.id;
      const copied = routinesCopied ? ` 예약(루틴) ${routinesCopied}개는 꺼 둔 채로 가져왔어요.` : '';
      store.addMessage(
        'assistant',
        `안녕하세요, ${bot.name}이에요. ${from} 봇을 복제해 같은 설정으로 시작해요.${copied}`,
        bot.id,
        t,
      );
      return { bot: view(user, bot), routinesCopied };
    });
  });
}
