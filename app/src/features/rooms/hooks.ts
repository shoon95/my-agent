import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/features/auth/auth';
import { chatApi } from '@/features/chat/api';
import { type EventListener, useChat } from '@/features/chat/chat';
import { ApiError } from '@/shared/api/client';
import { useLoad, useReloadOnFocus } from '@/shared/useLoad';
import { botColor } from '@/shared/ui/ui';
import { type Room, type RoomInput, type RoomMessage, roomsApi } from './api';
import type { BotInfo } from './parts';
import { type Answering, answeringFromRuns, applyRunEvent, mergeMessages, PAGE, roomMessageOf, sortRooms } from './state';

const NO_LOGIN = () => Promise.reject(new Error('로그인 필요'));
const errorText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** 화면이 떠 있는 동안 이벤트 채널을 함께 듣는다. 매 렌더의 최신 handler를 부른다. */
function useEvents(handler: EventListener) {
  const { listen } = useChat();
  const ref = useRef(handler);
  useEffect(() => {
    ref.current = handler;
  });
  useEffect(() => listen({ onEvent: (n, d) => ref.current.onEvent?.(n, d), onReset: () => ref.current.onReset?.() }), [listen]);
}

/** 봇 id → 이름·설명·얼굴 색. 봇 목록을 아직 읽지 않았으면 읽는다. 모르는 봇은 id를 이름으로 보인다. */
export function useBotInfo() {
  const { bots, reloadBots } = useChat();
  const { avatarColor } = useAuth();
  useEffect(() => {
    if (bots === null) void reloadBots();
  }, [bots, reloadBots]);
  return useMemo(() => {
    const all: BotInfo[] = (bots ?? []).map((b) => ({ id: b.id, name: b.name, title: b.title, color: botColor(b.id, avatarColor) }));
    const get = (id: string): BotInfo =>
      all.find((b) => b.id === id) ?? { id, name: id === 'assistant' ? '비서' : id, color: botColor(id, avatarColor) };
    return { all, get, ready: bots !== null, reload: reloadBots };
  }, [bots, avatarColor, reloadBots]);
}

/** 단톡방 목록과 방마다 마지막 메시지. 새 메시지가 이벤트로 오면 그 방 한 줄을 바꾸고 순서를 다시 정한다. */
export function useRooms() {
  const { token } = useAuth();
  const load = useCallback(async () => {
    if (!token) return NO_LOGIN();
    const { rooms } = await roomsApi.list(token);
    const lasts = await Promise.all(
      rooms.map((r) => (r.lastSeq ? roomsApi.messages(token, r.id, 1).then((x) => x.messages.at(-1) ?? null, () => null) : null)),
    );
    return rooms.map((room, i) => ({ room, last: lasts[i] }));
  }, [token]);
  const { data, loading, failed, reload } = useLoad(load);
  useReloadOnFocus(reload);
  const [latest, setLatest] = useState<Record<number, RoomMessage>>({});
  useEffect(() => setLatest({}), [data]);
  useEvents({
    onEvent: (name, d) => {
      const m = roomMessageOf(name, d);
      if (m) setLatest((x) => (x[m.roomId] && x[m.roomId].seq >= m.seq ? x : { ...x, [m.roomId]: m }));
    },
    onReset: reload,
  });
  const rooms = useMemo(
    () =>
      data &&
      sortRooms(data.map((r) => ({ ...r, last: latest[r.room.id] && latest[r.room.id].seq > (r.last?.seq ?? 0) ? latest[r.room.id] : r.last }))),
    [data, latest],
  );
  return { rooms, loading, failed, reload };
}

/**
 * 단톡방 하나의 대화. 처음 최신 PAGE개, loadOlder로 그 앞 기록. 이벤트로 온 메시지는 seq로 합치고,
 * 이벤트 채널이 reset되면(끊긴 사이를 모름) 처음부터 다시 읽는다. answering은 지금 답을 쓰는 봇이다.
 */
export function useRoom(id: number) {
  const { token } = useAuth();
  const [room, setRoom] = useState<Room | null>(null);
  const [messages, setMessages] = useState<RoomMessage[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing' | 'failed'>('loading');
  const [hasMore, setHasMore] = useState(false);
  const [older, setOlder] = useState(false);
  const [answering, setAnswering] = useState<Answering>({});
  const seq = useRef(0);

  const reload = useCallback(async () => {
    if (!token) return;
    const n = ++seq.current;
    setStatus((s) => (s === 'ready' ? s : 'loading'));
    try {
      const [{ rooms }, page, { runs }] = await Promise.all([roomsApi.list(token), roomsApi.messages(token, id, PAGE), chatApi.runs(token)]);
      if (n !== seq.current) return;
      const found = rooms.find((r) => r.id === id) ?? null;
      setRoom(found);
      // 읽는 사이 이벤트로 온 더 새 메시지는 남긴다. 이전 기록 페이지는 버리고 최신부터 다시 본다.
      const top = page.messages.at(-1)?.seq ?? 0;
      setMessages((cur) => mergeMessages(page.messages, cur.filter((m) => m.seq > top)));
      setHasMore(page.messages.length === PAGE);
      setAnswering(answeringFromRuns(runs, id));
      setStatus(found ? 'ready' : 'missing');
    } catch (e) {
      if (n !== seq.current) return;
      setStatus(e instanceof ApiError && e.status === 404 ? 'missing' : 'failed');
    }
  }, [token, id]);
  useEffect(() => void reload(), [reload]);
  useReloadOnFocus(useCallback(() => void reload(), [reload]));

  useEvents({
    onEvent: (name, d) => {
      const m = roomMessageOf(name, d);
      if (m?.roomId === id) setMessages((cur) => mergeMessages(cur, [m]));
      setAnswering((a) => applyRunEvent(a, id, name, d));
    },
    onReset: () => void reload(),
  });

  const loadOlder = useCallback(async () => {
    const first = messages[0]?.seq;
    if (!token || older || !hasMore || !first) return;
    setOlder(true);
    try {
      const page = await roomsApi.messages(token, id, PAGE, first);
      setMessages((cur) => mergeMessages(page.messages, cur));
      setHasMore(page.messages.length === PAGE);
    } catch {
      // 다음에 다시 올리면 또 읽는다.
    } finally {
      setOlder(false);
    }
  }, [token, id, older, hasMore, messages]);

  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  /** 보냈으면 true. 실패하면 오류를 남기고 false(입력은 화면이 그대로 둔다). */
  const send = useCallback(
    async (text: string, replyTo?: number) => {
      if (!token || sending) return false;
      setSending(true);
      setSendError(null);
      const ok = await roomsApi.send(token, id, replyTo ? { text, replyTo } : { text }).then(
        ({ message }) => (setMessages((cur) => mergeMessages(cur, [message])), true),
        (e) => (setSendError(errorText(e, '보내지 못했어요. 다시 보내 주세요.')), false),
      );
      setSending(false);
      return ok;
    },
    [token, id, sending],
  );

  return { room, messages, status, reload, hasMore, older, loadOlder, answering, send, sending, sendError };
}

/** 새 단톡방 만들기. 만든 방을 돌려주고, 실패하면 null과 오류 문구 */
export function useCreateRoom() {
  const { token } = useAuth();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const create = async (input: RoomInput): Promise<Room | null> => {
    if (!token || saving) return null;
    setSaving(true);
    setError(null);
    const room = await roomsApi.create(token, input).then(
      (r) => r.room,
      (e) => (setError(errorText(e, '방을 만들지 못했어요. 다시 눌러 주세요.')), null),
    );
    setSaving(false);
    return room;
  };
  return { create, saving, error };
}

type SettingsAction = 'name' | 'members' | 'remove';

/**
 * 방 설정: 방 하나를 읽고 이름·멤버를 고치거나 방을 지운다. 고치면 서버가 돌려준 방으로 바로 바꾼다.
 * 오류는 일마다 따로 두어 그 버튼 가까이에 보인다. 한 번에 하나만 보낸다.
 */
export function useRoomSettings(id: number) {
  const { token } = useAuth();
  const load = useCallback(async () => {
    if (!token) return NO_LOGIN();
    const { rooms } = await roomsApi.list(token);
    return rooms.find((r) => r.id === id) ?? null;
  }, [token, id]);
  const { data, loading, failed, reload } = useLoad(load);
  const [patched, setPatched] = useState<Room | null>(null);
  useEffect(() => setPatched(null), [data]);
  const [busy, setBusy] = useState<SettingsAction | null>(null);
  const [errors, setErrors] = useState<Partial<Record<SettingsAction, string>>>({});
  const clearError = useCallback((kind: SettingsAction) => setErrors((e) => (e[kind] ? { ...e, [kind]: undefined } : e)), []);

  /** 성공하면 true. 실패하면 그 일의 오류 문구를 남긴다. */
  async function act(kind: SettingsAction, call: (token: string) => Promise<void>, fallback: string) {
    if (!token || busy) return false;
    setBusy(kind);
    clearError(kind);
    try {
      await call(token);
      return true;
    } catch (e) {
      setErrors((x) => ({ ...x, [kind]: errorText(e, fallback) }));
      return false;
    } finally {
      setBusy(null);
    }
  }

  const save = (kind: 'name' | 'members', body: Partial<RoomInput>) =>
    act(kind, async (t) => setPatched((await roomsApi.update(t, id, body)).room), '저장하지 못했어요. 다시 눌러 주세요.');
  const remove = () => act('remove', (t) => roomsApi.remove(t, id).then(() => undefined), '지우지 못했어요. 다시 눌러 주세요.');

  return { room: patched ?? data, loading, failed, reload, busy, errors, clearError, save, remove };
}
