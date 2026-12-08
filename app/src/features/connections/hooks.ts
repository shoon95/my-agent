import * as WebBrowser from 'expo-web-browser';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/features/auth/auth';
import { type Bot, botsApi } from '@/features/bots/api';
import type { Levels } from '@/features/bots/form';
import { useBot } from '@/features/bots/hooks';
import { ApiError } from '@/shared/api/client';
import { useLoad, useReloadOnFocus } from '@/shared/useLoad';
import { type Connection, type ConnectionAuth, type ConnectionInput, connectionsApi, type ToolsResult } from './api';
import { botConnectionsPatch, type ConnectionField, type FetchProblem, fetchProblem, saveError, toggleId } from './form';
import { googleErrorText } from './google';
import { authSession, finishFailure, finishOnce, OAUTH_RETURN_URL, type OAuthOutcome, type OAuthStep, oauthReturnOf, oauthStep, sessionStep } from './oauth';

export type { Connection };

const NO_LOGIN = () => Promise.reject(new Error('로그인 필요'));
type SaveError = { field: ConnectionField | null; text: string };
const toSaveError = (e: unknown, fallback: string): SaveError => (e instanceof ApiError ? saveError(e.code, e.message) : { field: null, text: fallback });
const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
const problemOf = (r: ToolsResult): FetchProblem | null => (r.toolsError ? fetchProblem(r.toolsError.code, r.toolsError.message) : null);
/** 로그인 실패는 서버 문구 대신 코드별 고정 문구로(Google 설정 없음 포함) */
const toOAuthError = (e: unknown, fallback: string): SaveError => ({ field: null, text: e instanceof ApiError ? googleErrorText(e.code, fallback) : fallback });

/** 로그인을 마친 결과. result는 finish를 불렀을 때만 있다. */
type Finished = { outcome: OAuthOutcome; result: ToolsResult | null };
/** 다음 할 일이 finish면 handle로 마친다(같은 handle은 한 번만 보낸다). 실패하면 ApiError(oauth_expired 등) */
function finishStep(token: string, step: OAuthStep): Promise<Finished> {
  if ('done' in step) return Promise.resolve({ outcome: step.done, result: null });
  const { id, handle } = step.finish;
  return finishOnce(handle, async () => ({ outcome: 'connected' as const, result: await connectionsApi.oauthFinish(token, id, handle) }));
}

/**
 * 로그인으로 연결: 시작 → 로그인 창(돌아오면 닫힘) → 돌아온 주소의 handle로 마무리.
 * 창을 닫는 사이 앱 링크로 온 주소도 쓴다. 실패하면 ApiError(시작·마무리 실패 코드)
 */
async function loginFlow(token: string, id: number): Promise<Finished> {
  const { authorizeUrl } = await connectionsApi.oauthStart(token, id);
  authSession.begin();
  let res: { type: string; url?: string } = { type: 'cancel' };
  let late: string | null = null;
  try {
    res = await WebBrowser.openAuthSessionAsync(authorizeUrl, OAUTH_RETURN_URL);
  } finally {
    late = authSession.end();
  }
  return finishStep(token, sessionStep(res, id, late));
}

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

/** Google 계정 연결의 결과: 만든 연결 id와 로그인 결과. code는 로그인 시작·마무리 실패 코드(문구는 연결 화면이 고른다) */
export type GoogleConnected = { id: number; outcome: OAuthOutcome; problem: FetchProblem | null; code: string | null };

/**
 * Google 계정 연결: 연결을 만들고 바로 그 연결로 로그인한다. 로그인 창을 닫거나 실패해도 만든 연결은 남는다(연결 화면에서 다시 로그인).
 * 만들지 못하면 null(error에 까닭). 두 번 눌러도 한 번만 한다.
 */
export function useConnectGoogle() {
  const { token } = useAuth();
  const running = useRef(false);
  const [busy, setBusy] = useState<'create' | 'login' | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function connect(): Promise<GoogleConnected | null> {
    if (!token || running.current) return null;
    running.current = true;
    setBusy('create');
    setError(null);
    try {
      let id: number;
      try {
        id = (await connectionsApi.createGoogle(token)).connection.id;
      } catch (e) {
        setError(e instanceof ApiError ? googleErrorText(e.code, e.message) : '연결하지 못했어요. 다시 눌러 주세요.');
        return null;
      }
      setBusy('login');
      try {
        const done = await loginFlow(token, id);
        return { id, outcome: done.outcome, problem: done.result && problemOf(done.result), code: null };
      } catch (e) {
        const code = e instanceof ApiError ? e.code : '';
        return { id, outcome: finishFailure(code), problem: null, code: code || null };
      }
    } finally {
      running.current = false;
      setBusy(null);
    }
  }
  return { connect, busy, error };
}

type Action = 'name' | 'enabled' | 'token' | 'refresh' | 'remove' | 'login' | 'logout';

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
  const run = async (at: Action, fn: (token: string) => Promise<unknown>, fallback: string, toError = toSaveError) => {
    if (!token || busy) return false;
    setBusy(at);
    setError(null);
    try {
      await fn(token);
      return true;
    } catch (e) {
      setError({ at, ...toError(e, fallback) });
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
  const finished = (r: ToolsResult | null) => {
    if (r) (setSaved(r.connection), setProblem(problemOf(r)));
  };

  /**
   * 로그인으로 연결: 시작 → 로그인 창(돌아오면 닫힘) → 돌아온 주소의 handle로 마무리 → 연결을 바꾼다.
   * 결과(실패면 null, error에 까닭). 창을 닫는 사이 앱 링크로 온 주소도 쓴다.
   */
  async function login(): Promise<OAuthOutcome | null> {
    let out: OAuthOutcome | null = null;
    await run(
      'login',
      async (t) => {
        const done = await loginFlow(t, id);
        finished(done.result);
        out = done.outcome;
      },
      `로그인하지 못했어요. ${again}`,
      toOAuthError,
    );
    return out;
  }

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
    login,
    /** 앱 링크로 로그인을 마치고 돌아왔을 때(oauth 화면이 마쳤다): 까닭을 바꾸고 다시 읽는다. */
    loggedIn: useCallback((p: FetchProblem | null) => (setProblem(p), reload()), [reload]),
    /** 로그인 연결 끊기: 토큰을 지우고 서비스에 폐기를 알린다. 연결은 남는다. */
    logout: () =>
      run('logout', async (t) => (setSaved((await connectionsApi.oauthDisconnect(t, id)).connection), setProblem(null)), `로그인 연결을 끊지 못했어요. ${again}`, toOAuthError),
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

/**
 * 앱 링크(myagent://oauth?…)로 돌아온 로그인을 마친다(oauth 화면). 로그인 창이 받은 주소는 이리 오지 않는다(+native-intent).
 * 결과가 나오기 전에는 null. id는 돌아갈 연결(시간이 지나 서버가 모르면 null).
 */
export function useOAuthReturn(params: Record<string, string | string[] | undefined>) {
  const { token } = useAuth();
  const [done, setDone] = useState<{ outcome: OAuthOutcome; id: number | null; problem: FetchProblem | null } | null>(null);
  const ret = oauthReturnOf(params);
  const key = ret ? `${ret.connection}:${ret.result}:${ret.handle}` : '';
  useEffect(() => {
    if (!token) return;
    const r = oauthReturnOf(params);
    const id = r?.connection ?? null;
    finishStep(token, oauthStep(r))
      .then((f) => setDone({ outcome: f.outcome, id, problem: f.result && problemOf(f.result) }))
      .catch((e: unknown) => setDone({ outcome: finishFailure(e instanceof ApiError ? e.code : ''), id, problem: null }));
    // 같은 돌아온 값(key)이면 다시 하지 않는다(params는 그릴 때마다 새 객체다).
  }, [token, key]);
  return done;
}
