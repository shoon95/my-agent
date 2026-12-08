import { fetch as streamFetch } from 'expo/fetch';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { API_URL, api, type Bot, type Message } from './api';
import { useAuth } from './auth';
import { type ChatState, emptyThread, initialChatState, reduce } from './chatState';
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
};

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
  const loading = useRef(new Map<string, Promise<boolean>>());

  useEffect(() => {
    if (!token) return;
    const stream = new EventStream({
      url: `${API_URL}/v1/events`,
      token,
      fetch: streamFetch as unknown as StreamFetch,
      onEvent: (name, data) => dispatch({ type: 'event', name, data }),
      onReset: () => {
        dispatch({ type: 'reset' });
        api.runs(token).then(({ runs }) => dispatch({ type: 'runs', runs }), () => {});
      },
      onUnauthorized: () => void signOut(),
    });
    stream.start();
    return () => stream.stop();
  }, [token, signOut]);

  const reloadBots = useCallback(async () => {
    if (!token) return false;
    try {
      setBots((await api.bots(token)).bots);
      return true;
    } catch {
      return false;
    }
  }, [token]);

  const load = useCallback(
    (botId: string) => {
      const inFlight = loading.current.get(botId);
      if (inFlight) return inFlight;
      if (!token) return Promise.resolve(false);
      const p = api
        .messages(token, botId)
        .then(({ messages }) => {
          dispatch({ type: 'loaded', botId, messages });
          return true;
        })
        .catch(() => false)
        .finally(() => loading.current.delete(botId));
      loading.current.set(botId, p);
      return p;
    },
    [token],
  );

  const received = useCallback((message: Message) => dispatch({ type: 'event', name: 'user', data: { botId: message.botId, message } }), []);

  const value = useMemo(() => ({ state, bots, reloadBots, load, received }), [state, bots, reloadBots, load, received]);
  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
}

export function useChat(): ChatContextValue {
  const v = useContext(ChatContext);
  if (!v) throw new Error('EventsProvider 밖에서 useChat을 썼어요.');
  return v;
}

/** 봇 하나의 대화. 처음 쓸 때와 reset 뒤에 메시지를 다시 읽는다. */
export function useThread(botId: string) {
  const { state, load } = useChat();
  const thread = state.threads[botId] ?? emptyThread;
  const [failed, setFailed] = useState(false);
  const reload = useCallback(() => {
    setFailed(false);
    void load(botId).then((ok) => setFailed(!ok));
  }, [botId, load]);
  useEffect(() => {
    if (!thread.loaded) reload();
  }, [thread.loaded, reload]);
  return { thread, failed, reload };
}

/** 여러 봇의 대화(목록 화면용). 아직 읽지 않은 봇은 읽는다. */
export function useThreads(botIds: string[]) {
  const { state, load } = useChat();
  // 글 조각마다 다시 읽지 않도록, 읽어야 할 봇 목록이 바뀔 때만 읽는다.
  const missing = botIds.filter((id) => !state.threads[id]?.loaded).join('\n');
  useEffect(() => {
    if (missing) for (const id of missing.split('\n')) void load(id);
  }, [missing, load]);
  return state.threads;
}
