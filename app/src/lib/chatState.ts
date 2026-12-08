import type { Message, Run, RunStatus, Task } from './api';

/** 답을 만드는 중인 실행. 글은 done이 오기 전까지 여기에 쌓인다. */
export type Live = { text: string; status: RunStatus };

/** 봇 하나의 대화. live와 tasks의 키는 각각 실행 id, 할 일 id다. */
export type Thread = {
  messages: Message[];
  live: Record<number, Live>;
  tasks: Record<number, Task>;
  /** REST로 메시지를 읽었는지. reset이 오면 false로 돌아가 화면이 다시 읽는다. */
  loaded: boolean;
  /** 마지막 실행이 실패한 이유. 다음 메시지를 보내면 지운다. */
  error: string | null;
};

export type ChatState = { threads: Record<string, Thread> };

export type ChatAction =
  | { type: 'loaded'; botId: string; messages: Message[] }
  | { type: 'event'; name: string; data: unknown }
  | { type: 'runs'; runs: Run[] }
  | { type: 'reset' };

export const initialChatState: ChatState = { threads: {} };

export const emptyThread: Thread = { messages: [], live: {}, tasks: {}, loaded: false, error: null };

/** 이벤트 채널의 데이터. 모든 이벤트에 botId·runId가 붙는다. */
type EventData = { botId: string; runId: number; message?: Message | string; text?: string; run?: Run; task?: Task };

export function reduce(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'loaded':
      return update(state, action.botId, (t) => ({ ...t, loaded: true, messages: merge(t.messages, action.messages) }));
    case 'event':
      return onEvent(state, action.name, action.data);
    case 'runs': {
      // 도는 실행만 남긴다. 연결이 끊긴 사이 끝난 실행은 지워진다.
      let next = mapThreads(state, (t) => ({ ...t, live: {} }));
      for (const run of action.runs) {
        const text = state.threads[run.botId]?.live[run.id]?.text ?? '';
        next = update(next, run.botId, (t) => ({ ...t, live: { ...t.live, [run.id]: { text, status: run.status } } }));
      }
      return next;
    }
    case 'reset':
      return mapThreads(state, (t) => ({ ...t, loaded: false, live: {} }));
  }
}

function onEvent(state: ChatState, name: string, raw: unknown): ChatState {
  if (!raw || typeof raw !== 'object') return state;
  const d = raw as EventData;
  if (typeof d.botId !== 'string') return state;
  switch (name) {
    case 'user':
      if (typeof d.message !== 'object') return state;
      return update(state, d.botId, (t) => ({ ...t, error: null, messages: merge(t.messages, [d.message as Message]) }));
    case 'done':
      if (typeof d.message !== 'object') return state;
      return update(state, d.botId, (t) => ({ ...t, messages: merge(t.messages, [d.message as Message]), live: without(t.live, d.runId) }));
    case 'text':
      return update(state, d.botId, (t) => ({
        ...t,
        live: { ...t.live, [d.runId]: { text: (t.live[d.runId]?.text ?? '') + (d.text ?? ''), status: 'running' } },
      }));
    case 'run': {
      const run = d.run;
      if (!run) return state;
      return update(state, d.botId, (t) => {
        if (run.status === 'done' || run.status === 'failed') return { ...t, live: without(t.live, run.id) };
        return { ...t, live: { ...t.live, [run.id]: { text: t.live[run.id]?.text ?? '', status: run.status } } };
      });
    }
    case 'task': {
      const task = d.task;
      if (!task) return state;
      return update(state, d.botId, (t) => ({ ...t, tasks: { ...t.tasks, [task.id]: task } }));
    }
    case 'error':
      return update(state, d.botId, (t) => ({ ...t, error: typeof d.message === 'string' ? d.message : null }));
    default:
      // 아직 모르는 이벤트(나중에 생길 승인 등)는 무시한다.
      return state;
  }
}

function update(state: ChatState, botId: string, fn: (t: Thread) => Thread): ChatState {
  return { threads: { ...state.threads, [botId]: fn(state.threads[botId] ?? emptyThread) } };
}

function mapThreads(state: ChatState, fn: (t: Thread) => Thread): ChatState {
  return { threads: Object.fromEntries(Object.entries(state.threads).map(([id, t]) => [id, fn(t)])) };
}

/** 메시지를 id로 합친다. 같은 메시지가 REST와 이벤트로 두 번 와도 한 번만 남는다. */
function merge(a: Message[], b: Message[]): Message[] {
  const byId = new Map<number, Message>();
  for (const m of a) byId.set(m.id, m);
  for (const m of b) byId.set(m.id, m);
  return [...byId.values()].sort((x, y) => x.id - y.id);
}

function without<T>(rec: Record<number, T>, key: number): Record<number, T> {
  if (!(key in rec)) return rec;
  const next = { ...rec };
  delete next[key];
  return next;
}

export function lastMessage(t: Thread | undefined): Message | undefined {
  return t?.messages[t.messages.length - 1];
}

/** 이 봇이 답을 기다리거나 쓰는 중인지 */
export function isBusy(t: Thread | undefined): boolean {
  return !!t && Object.keys(t.live).length > 0;
}
