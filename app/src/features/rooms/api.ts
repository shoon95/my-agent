import { request } from '@/shared/api/client';

/** server/src/modules/rooms/store.ts의 Room. botIds는 넣은 순서, lastSeq는 마지막 메시지 seq(없으면 0) */
export type Room = { id: number; name: string; botIds: string[]; lastSeq: number; createdAt: number; updatedAt: number };

/**
 * server/src/modules/rooms/store.ts의 RoomMessage. seq는 방 안에서 1부터 하나씩 는다.
 * role: user(나), bot(멤버 봇, botId), system(서버 안내. 예: 봇 답 횟수 상한에 닿음)
 */
export type RoomMessage = {
  roomId: number; seq: number; role: 'user' | 'bot' | 'system'; botId: string | null; text: string;
  /** 이 메시지가 답하는 메시지 seq */
  replyTo: number | null; runId: number | null; createdAt: number;
};

export type RoomInput = { name: string; botIds: string[] };

export const roomsApi = {
  list: (token: string) => request<{ rooms: Room[] }>('/v1/rooms', { token }),
  /** 방은 20개까지(넘으면 409 room_limit), 멤버는 1~8명 */
  create: (token: string, body: RoomInput) => request<{ room: Room }>('/v1/rooms', { method: 'POST', body, token }),
  /** 이름·멤버 고치기. botIds를 주면 멤버를 그 목록(순서 그대로)으로 바꾼다. 멤버는 1~8명 */
  update: (token: string, id: number, body: Partial<RoomInput>) =>
    request<{ room: Room }>(`/v1/rooms/${id}`, { method: 'PATCH', body, token }),
  /** 방을 지운다. 서버가 방 메시지도 함께 지운다. */
  remove: (token: string, id: number) => request<{ ok: true }>(`/v1/rooms/${id}`, { method: 'DELETE', token }),
  /** 최신 limit개를 오래된 순서로. before(seq)를 주면 그 앞의 기록 */
  messages: (token: string, id: number, limit: number, before?: number) =>
    request<{ messages: RoomMessage[] }>(`/v1/rooms/${id}/messages?limit=${limit}${before ? `&before=${before}` : ''}`, { token }),
  /** 내 메시지를 남기고 바로 돌려준다. 봇 답은 이벤트 채널의 room_message로 온다. */
  send: (token: string, id: number, body: { text: string; replyTo?: number }) =>
    request<{ message: RoomMessage }>(`/v1/rooms/${id}/messages`, { method: 'POST', body, token }),
};
