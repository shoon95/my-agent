import { fetch as streamFetch } from 'expo/fetch';
import { createContext, type Dispatch, type ReactNode, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { approvalsApi } from '@/features/approvals/api';
import { type Bot, botsApi } from '@/features/bots/api';
import { handoffsApi } from '@/features/browser/api';
import { loginsApi } from '@/features/logins/api';
import { API_URL } from '@/shared/api/client';
import { chatApi, type Message } from './api';
import { useAuth } from '@/features/auth/auth';
import { type ChatAction, type ChatState, emptyThread, initialChatState, reduce } from './state';
import { EventStream, type StreamFetch } from './events';

type ChatContextValue = {
  state: ChatState;
  bots: Bot[] | null;
  /** 봇 목록을 다시 읽는다. 실패하면 false. */
  reloadBots: () => Promise<boolean>;
  /** 봇 대화의 메시지를 REST로 읽는다. 같은 봇을 이미 읽는 중이면 그 결과를 기다린다. */
  load: (botId: string) => Promise<boolean>;
  /** 보낸 메시지가 저장됐다(이벤트 채널보다 먼저 알 수 있다). */
  received: (message: Message) => void;
  /** 다른 기능(승인 등)이 REST 응답을 상태에 넣을 때 쓴다. 응답에는 요청할 때의 epoch()를 붙인다. */
  dispatch: Dispatch<ChatAction>;
  epoch: () => number;
  /** 이벤트를 받을 때마다 부른다(놓친 이벤트를 이어 받을 수 없을 때는 name이 'reset'). 돌려준 함수로 그만 받는다. */
  listen: (fn: Listener) => () => void;
};
type Listener = (name: string, data: unknown) => void;

const ChatContext = createContext<ChatContextValue | null>(null);

/** 로그인한 동안 이벤트 채널을 하나 열어 두고 모든 봇의 대화 상태를 모은다. 회원이 바뀌면 상태를 새로 만든다. */
export function EventsProvider({ children }: { children: ReactNode }) {
  const { token } = useAuth();
  return <Scoped key={token ?? ''}>{children}</Scoped>;
}

function Scoped({ children }: { children: ReactNode }) {
  const { token, signOut } = useAuth();
  const [state, dispatch] = useReducer(reduce, initialChatState);
  const [bots, setBots] = useState<Bot[] | null>(null);
  const loading = useRef(new Map<string, { epoch: number; p: Promise<boolean> }>());
  // reducer의 epoch와 같은 값. 요청을 보낼 때 붙여, 응답이 왔을 때 그 사이 reset이 있었는지 reducer가 가린다.
  const epoch = useRef(initialChatState.epoch);
  const listeners = useRef(new Set<Listener>());

  useEffect(() => {
    if (!token) return;
    const stream = new EventStream({
      url: `${API_URL}/v1/events`,
      token,
      fetch: streamFetch as unknown as StreamFetch,
      onEvent: (name, data) => {
        dispatch({ type: 'event', name, data });
        for (const fn of listeners.current) fn(name, data);
      },
      onReset: () => {
        for (const fn of listeners.current) fn('reset', null);
        const at = ++epoch.current;
        dispatch({ type: 'reset' });
        const runs = chatApi.runs(token).then(({ runs }) => dispatch({ type: 'runs', epoch: at, runs }), () => {});
        Promise.all([chatApi.tasks(token, 'running'), chatApi.tasks(token, 'waiting_approval')]).then(
          (res) => dispatch({ type: 'tasks', epoch: at, tasks: res.flatMap((r) => r.tasks) }),
          () => {},
        );
        // 승인 카드를 띄울 대화는 실행 목록으로 찾으니 실행 목록을 넣은 뒤에 넣는다.
        Promise.all([approvalsApi.list(token, { status: 'pending', limit: 200 }), runs]).then(
          ([{ approvals }]) => dispatch({ type: 'approvals', epoch: at, approvals }),
          () => {},
        );
        // 기다리는 로그인 요청과, 끊긴 사이 값을 넣는 중이던 요청(결과 이벤트가 이어서 온다).
        Promise.all([loginsApi.list(token, { status: 'pending' }), loginsApi.list(token, { status: 'answered' })]).then(
          (res) => dispatch({ type: 'logins', epoch: at, requests: res.flatMap((r) => r.requests) }),
          () => {},
        );
        // 잡기를 기다리거나 조작 중인 넘겨받기
        Promise.all([handoffsApi.list(token, 'pending'), handoffsApi.list(token, 'active')]).then(
          (res) => dispatch({ type: 'handoffs', epoch: at, handoffs: res.flatMap((r) => r.handoffs) }),
          () => {},
        );
      },
      onUnauthorized: () => void signOut(),
    });
    stream.start();
    return () => stream.stop();
  }, [token, signOut]);

  const reloadBots = useCallback(async () => {
    if (!token) return false;
    try {
      setBots((await botsApi.bots(token)).bots);
      return true;
    } catch {
      return false;
    }
  }, [token]);

  const load = useCallback(
    (botId: string) => {
      const at = epoch.current;
      // reset 전에 보낸 요청은 기다리지 않는다. 그 응답은 reducer가 버린다.
      const inFlight = loading.current.get(botId);
      if (inFlight?.epoch === at) return inFlight.p;
      if (!token) return Promise.resolve(false);
      const p = chatApi
        .messages(token, botId)
        .then(({ messages }) => {
          dispatch({ type: 'loaded', epoch: at, botId, messages });
          return true;
        })
        .catch(() => false)
        .finally(() => {
          if (loading.current.get(botId)?.p === p) loading.current.delete(botId);
        });
      loading.current.set(botId, { epoch: at, p });
      return p;
    },
    [token],
  );

  const received = useCallback((message: Message) => dispatch({ type: 'event', name: 'user', data: { botId: message.botId, message } }), []);

  const getEpoch = useCallback(() => epoch.current, []);
  const listen = useCallback((fn: Listener) => {
    listeners.current.add(fn);
    return () => void listeners.current.delete(fn);
  }, []);
  const value = useMemo(
    () => ({ state, bots, reloadBots, load, received, dispatch, epoch: getEpoch, listen }),
    [state, bots, reloadBots, load, received, getEpoch, listen],
  );
  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
}

export function useChat(): ChatContextValue {
  const v = useContext(ChatContext);
  if (!v) throw new Error('EventsProvider 밖에서 useChat을 썼어요.');
  return v;
}

/** 봇 하나의 대화. 처음 쓸 때와 reset 뒤에 메시지를 다시 읽는다(읽기에 실패해 있던 대화도 reset이 오면 다시 읽는다). */
export function useThread(botId: string) {
  const { state, load } = useChat();
  const thread = state.threads[botId] ?? emptyThread;
  const [failed, setFailed] = useState(false);
  const seq = useRef(0);
  const reload = useCallback(() => {
    // 늦게 끝난 이전 읽기의 결과가 최신 결과를 덮지 않게 마지막 읽기 결과만 쓴다.
    const n = ++seq.current;
    setFailed(false);
    void load(botId).then((ok) => {
      if (n === seq.current) setFailed(!ok);
    });
  }, [botId, load]);
  useEffect(() => {
    if (!thread.loaded) reload();
  }, [thread.loaded, reload, state.epoch]);
  return { thread, failed, reload };
}

/** 여러 봇의 대화(목록 화면용). 아직 읽지 않은 봇은 읽는다. */
export function useThreads(botIds: string[]) {
  const { state, load } = useChat();
  // 글 조각마다 다시 읽지 않도록, 읽어야 할 봇 목록이 바뀔 때만 읽는다.
  const missing = botIds.filter((id) => !state.threads[id]?.loaded).join('\n');
  // reset(epoch)이 오면 읽기에 실패했던 봇도 다시 읽는다.
  useEffect(() => {
    if (missing) for (const id of missing.split('\n')) void load(id);
  }, [missing, load, state.epoch]);
  return state.threads;
}

/** 이벤트 채널의 이벤트를 받는다. fn이 바뀌어도 다시 붙이지 않고 가장 최근 fn을 부른다. */
export function useServerEvents(fn: Listener) {
  const { listen } = useChat();
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => listen((name, data) => latest.current(name, data)), [listen]);
}

/** 봇 id로 이름을 찾는다. 봇 목록을 아직 읽지 않았으면 읽는다. 모르는 봇은 id를 그대로 보인다. */
export function useBotNames(): (botId: string) => string {
  const { bots, reloadBots } = useChat();
  useEffect(() => {
    if (bots === null) void reloadBots();
  }, [bots, reloadBots]);
  return useCallback((botId: string) => bots?.find((b) => b.id === botId)?.name ?? (botId === 'assistant' ? '비서' : botId), [bots]);
}
