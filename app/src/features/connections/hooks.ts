import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/features/auth/auth';
import { type Bot, botsApi } from '@/features/bots/api';
import type { Levels } from '@/features/bots/form';
import { useBot } from '@/features/bots/hooks';
import { ApiError } from '@/shared/api/client';
import { useLoad, useReloadOnFocus } from '@/shared/useLoad';
import { type Connection, type ConnectionAuth, type ConnectionInput, connectionsApi, type ToolsResult } from './api';
import { botConnectionsPatch, type ConnectionField, type FetchProblem, fetchProblem, saveError, toggleId } from './form';

export type { Connection };

const NO_LOGIN = () => Promise.reject(new Error('로그인 필요'));
type SaveError = { field: ConnectionField | null; text: string };
const toSaveError = (e: unknown, fallback: string): SaveError => (e instanceof ApiError ? saveError(e.code, e.message) : { field: null, text: fallback });
const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
const problemOf = (r: ToolsResult): FetchProblem | null => (r.toolsError ? fetchProblem(r.toolsError.code, r.toolsError.message) : null);

/** 연결 목록과 봇 목록(쓰는 봇 수와 봇마다 고른 연결). 다른 화면에서 돌아오면 다시 읽는다. */
function useConnectionsAndBots() {
  const { token } = useAuth();
  const load = useCallback(async () => {
    if (!token) return NO_LOGIN();
    const [{ connections }, { bots }] = await Promise.all([connectionsApi.list(token), botsApi.bots(token)]);
    return { connections, bots };
  }, [token]);
  const l = useLoad(load);
  useReloadOnFocus(l.reload);
  return l;
}

export function useConnectionList() {
  const { data, ...rest } = useConnectionsAndBots();
  return { connections: data?.connections ?? null, bots: data?.bots ?? null, ...rest };
}

/** 새 연결. 서버가 주소를 검사하고 도구 목록까지 받아 오므로 몇 초 걸릴 수 있다. 실패하면 null(error에 까닭과 칸). */
export function useCreateConnection() {
  const { token } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SaveError | null>(null);
  const create = async (input: ConnectionInput) => {
    if (!token || busy) return null;
    setBusy(true);
    setError(null);
    try {
      const r = await connectionsApi.create(token, input);
      return { connection: r.connection, problem: problemOf(r) };
    } catch (e) {
      setError(toSaveError(e, '추가하지 못했어요. 다시 눌러 주세요.'));
      return null;
    } finally {
      setBusy(false);
    }
  };
  return { create, busy, error, clearError: useCallback(() => setError(null), []) };
}

type Action = 'name' | 'enabled' | 'token' | 'refresh' | 'remove';

/**
 * 연결 하나 보기·고치기·끊기와 쓰는 봇 고르기. 연결 하나를 읽는 경로가 없어 목록에서 찾는다.
 * 고치면 서버가 돌려준 연결로 바로 바꾸고, 봇 고르기는 그 봇의 connectionIds를 통째로 보낸다.
 * problem: 마지막으로 도구 목록을 받지 못한 까닭(추가 화면에서 넘겨받은 값으로 시작한다).
 */
export function useConnection(id: number, initialProblem: FetchProblem | null) {
  const { token } = useAuth();
  const { data, failed, reload } = useConnectionsAndBots();
  const [saved, setSaved] = useState<Connection | null>(null);
  const [botIds, setBotIds] = useState<Record<string, number[]>>({});
  const [pending, setPending] = useState<Record<string, true>>({});
  const [botError, setBotError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState<(SaveError & { at: Action }) | null>(null);
  const [problem, setProblem] = useState(initialProblem);
  useEffect(() => {
    setSaved(null);
    setBotIds({});
  }, [data]);
  const bots = useMemo(() => data?.bots.map((b) => ({ ...b, connectionIds: botIds[b.id] ?? b.connectionIds })) ?? null, [data, botIds]);

  /** 한 번에 하나만 한다. 실패하면 error.at에 무엇을 하다 실패했는지 남긴다. 성공하면 true */
  const run = async (at: Action, fn: (token: string) => Promise<unknown>, fallback: string) => {
    if (!token || busy) return false;
    setBusy(at);
    setError(null);
    try {
      await fn(token);
      return true;
    } catch (e) {
      setError({ at, ...toSaveError(e, fallback) });
      return false;
    } finally {
      setBusy(null);
    }
  };
  const refresh = async (t: string) => {
    const r = await connectionsApi.refresh(t, id);
    setSaved(r.connection);
    setProblem(problemOf(r));
  };
  const patch = async (t: string, body: { name?: string; enabled?: boolean; auth?: ConnectionAuth }) => setSaved((await connectionsApi.update(t, id, body)).connection);
  const again = '다시 눌러 주세요.';

  /** 이 연결을 봇에게 켜거나 끈다. 같은 봇을 보내는 중이면 무시한다(스위치도 막혀 있다). */
  async function toggleBot(bot: Bot, on: boolean) {
    if (!token || pending[bot.id]) return;
    setPending((p) => ({ ...p, [bot.id]: true }));
    setBotError(null);
    try {
      const r = await connectionsApi.setBotConnections(token, bot.id, toggleId(bot.connectionIds, id, on));
      setBotIds((x) => ({ ...x, [bot.id]: r.connectionIds }));
    } catch (e) {
      setBotError(message(e, `${bot.name}에게 바꾸지 못했어요. ${again}`));
    } finally {
      setPending(({ [bot.id]: _, ...rest }) => rest);
    }
  }

  return {
    connection: saved ?? data?.connections.find((c) => c.id === id) ?? null,
    bots,
    missing: !!data && !data.connections.some((c) => c.id === id),
    failed,
    reload,
    busy,
    error,
    problem,
    clearError: useCallback(() => setError(null), []),
    rename: (name: string) => run('name', (t) => patch(t, { name }), `이름을 바꾸지 못했어요. ${again}`),
    setEnabled: (enabled: boolean) => run('enabled', (t) => patch(t, { enabled }), `바꾸지 못했어요. ${again}`),
    /** 토큰을 바꾸고 바로 도구 목록을 다시 받아 새 토큰이 맞는지 보인다. */
    changeToken: (auth: ConnectionAuth) => run('token', (t) => patch(t, { auth }).then(() => refresh(t)), `토큰을 바꾸지 못했어요. ${again}`),
    refresh: () => run('refresh', refresh, `도구 목록을 받지 못했어요. ${again}`),
    remove: () => run('remove', (t) => connectionsApi.remove(t, id), `끊지 못했어요. ${again}`),
    pending,
    botError,
    toggleBot,
  };
}

/**
 * 봇 하나의 연결(bots/x/connections): 봇·고를 수 있는 도구(useBot)와 모든 연결을 읽는다.
 * 저장은 바뀐 것만 보낸다: 쓸 연결이 바뀌면 PUT, 연결 도구 단계가 바뀌면 봇 PATCH(tools).
 */
export function useBotConnections(botId: string) {
  const b = useBot(botId);
  const { token } = useAuth();
  const load = useCallback(() => (token ? connectionsApi.list(token).then((r) => r.connections) : NO_LOGIN()), [token]);
  const list = useLoad(load);
  useReloadOnFocus(list.reload);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reload = () => (b.reload(), list.reload());

  /** 'saved': 보냄, 'same': 바뀐 것이 없음, null: 실패(error에 까닭) */
  async function save(ids: number[], levels: Levels): Promise<'saved' | 'same' | null> {
    if (!token || !b.bot || !list.data || saving) return null;
    const p = botConnectionsPatch(b.bot, list.data, ids, levels);
    if (!p.connectionIds && !p.tools) return 'same';
    setSaving(true);
    setError(null);
    try {
      if (p.connectionIds) await connectionsApi.setBotConnections(token, b.bot.id, p.connectionIds);
      if (p.tools) await botsApi.updateBot(token, b.bot.id, { tools: p.tools });
      return 'saved';
    } catch (e) {
      setError(message(e, '저장하지 못했어요. 다시 눌러 주세요.'));
      // 쓸 연결만 저장되고 도구 단계에서 실패했을 수 있어 다시 읽는다.
      reload();
      return null;
    } finally {
      setSaving(false);
    }
  }

  return { b: { ...b, failed: b.failed || list.failed, reload }, connections: list.data, save, saving, error, clearError: useCallback(() => setError(null), []) };
}
