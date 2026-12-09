import { AppError } from '../../core/errors.ts';
import { pageParams } from '../../infra/http/params.ts';
import { type Router, readJson } from '../../infra/http/router.ts';
import type { User } from '../accounts/service.ts';
import type { RoomService } from './service.ts';
import type { RoomStore } from './store.ts';

/** 단톡방 경로. 남의 방·없는 방은 모두 404다. */
export function registerRoomRoutes(
  router: Router<User>,
  deps: { scope: (user: User) => { rooms: RoomStore; roomChat: RoomService } },
) {
  const { scope } = deps;
  const room = (user: User, id: string) => {
    const r = scope(user).rooms.get(Number(id));
    if (!r) throw new AppError('not_found', 'not_found', '없는 방이에요.');
    return r;
  };

  router.get('/v1/rooms', ({ user }) => ({ rooms: scope(user).rooms.list() }));
  /** 새 방 {name, botIds} */
  router.post('/v1/rooms', async ({ req, user }) => ({
    room: scope(user).rooms.create(await readJson(req)),
  }));
  /** {name?, botIds?}. botIds를 주면 멤버를 그 목록으로 바꾼다. */
  router.patch('/v1/rooms/:id', async ({ req, params, user }) => ({
    room: scope(user).rooms.update(room(user, params.id).id, await readJson(req)),
  }));
  router.delete('/v1/rooms/:id', ({ params, user }) => {
    scope(user).rooms.remove(room(user, params.id).id);
    return { ok: true };
  });

  /** 최신 limit개를 오래된 순서로. before(seq)를 주면 그 앞의 기록. */
  router.get('/v1/rooms/:id/messages', ({ url, params, user }) => {
    const { limit, before } = pageParams(url);
    return { messages: scope(user).rooms.messages(room(user, params.id).id, limit, before) };
  });

  /** 메시지 {text, replyTo?}를 남기고 바로 돌려준다. 봇 답은 /v1/events의 room_message로 온다. */
  router.post('/v1/rooms/:id/messages', async ({ req, params, user }) => {
    const id = room(user, params.id).id;
    return { message: scope(user).roomChat.send(id, await readJson(req)).message };
  });
}
