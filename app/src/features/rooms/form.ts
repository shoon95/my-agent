import type { RoomInput } from './api';

/** 서버 상한(server/src/modules/rooms/store.ts)과 같다. 새 방은 둘 이상이어야 단톡방이다. */
export const MAX_MEMBERS = 8;
export const MIN_NEW_MEMBERS = 2;
export const MAX_NAME = 40;

const chars = (s: string) => [...s];

/** 고른 봇 이름을 이은 기본 방 이름. 길면 MAX_NAME자 안에서 자르고 …을 붙인다. */
export function defaultRoomName(names: string[]): string {
  const full = names.join(', ');
  return chars(full).length > MAX_NAME ? `${chars(full).slice(0, MAX_NAME - 1).join('').trimEnd()}…` : full;
}

/** 봇 하나를 넣거나 뺀다. 상한에 닿았으면 더 넣지 않는다(같은 배열을 돌려준다). */
export function toggleMember(ids: string[], id: string, max = MAX_MEMBERS): string[] {
  if (ids.includes(id)) return ids.filter((x) => x !== id);
  return ids.length >= max ? ids : [...ids, id];
}

/** "2명 골랐어요 (최대 8명)"처럼 고른 수와 남은 상한 */
export function pickedText(count: number, min: number): string {
  if (count >= MAX_MEMBERS) return `${MAX_MEMBERS}명까지 넣을 수 있어요.`;
  if (count < min) return `${count}명 골랐어요. ${min}명 이상 골라 주세요.`;
  return `${count}명 골랐어요. 최대 ${MAX_MEMBERS}명`;
}

export type RoomErrors = { name?: string; members?: string };

/**
 * 방 이름·멤버 검사. 이름을 비우면 fallback(기본 이름)을 쓰고, fallback도 없으면 이름을 적게 한다.
 * min은 새 방이면 2명이다(서버는 1명부터 받는다).
 */
export function validateRoom(
  d: { name: string; botIds: string[] },
  opts: { min: number; fallback?: string },
): { ok: true; input: RoomInput } | { ok: false; errors: RoomErrors } {
  const errors: RoomErrors = {};
  const name = d.name.trim() || (opts.fallback ?? '').trim();
  if (!name) errors.name = '방 이름을 적어 주세요.';
  else if (chars(name).length > MAX_NAME) errors.name = `방 이름은 ${MAX_NAME}자까지 쓸 수 있어요.`;
  if (d.botIds.length < opts.min) errors.members = `봇을 ${opts.min}명 이상 골라 주세요.`;
  else if (d.botIds.length > MAX_MEMBERS) errors.members = `봇은 ${MAX_MEMBERS}명까지 넣을 수 있어요.`;
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, input: { name, botIds: d.botIds } };
}
