import type { Message, Run, RunStatus, Task } from './api';
import type { Approval } from '../approvals/api';
import { type ApprovalMap, dropPending, upsertApproval } from '../approvals/state.ts';
import type { LoginRequest } from '../logins/api';
import { dropActive, type LoginMap, markBlocked, upsertLogin } from '../logins/state.ts';
import type { Handoff } from '../browser/api';
import { dropOpen, type HandoffMap, upsertHandoff } from '../browser/state.ts';
import type { Ask } from '../asks/api';
import { type AskMap, dropPendingAsks, upsertAsk } from '../asks/state.ts';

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
  /** reset 뒤 이벤트로 끝난(done·failed) 실행 id. 늦게 온 /v1/runs 응답이 이 실행을 되살리지 않게 한다. */
  ended: number[];
};

/**
 * roomRuns는 단톡방에서 도는 실행 id다. 그 실행의 글 조각·오류는 1:1 대화에 넣지 않는다(방 화면이 따로 본다).
 * epoch는 reset마다 1씩 오른다. REST 응답은 요청할 때의 epoch를 달고 와서, 그 사이 reset이 있었으면 버려진다.
 * approvals는 모든 봇의 승인 요청, logins는 봇 브라우저의 로그인 요청이다(값은 없다). 승인 화면과 봇 대화가 함께 본다.
 * handoffs는 봇 브라우저 넘겨받기 요청, asks는 봇이 버튼으로 묻는 카드다.
 */
export type ChatState = { threads: Record<string, Thread>; epoch: number; approvals: ApprovalMap; logins: LoginMap; handoffs: HandoffMap; asks: AskMap; roomRuns: number[] };

export type ChatAction =
  | { type: 'loaded'; epoch: number; botId: string; messages: Message[] }
  | { type: 'event'; name: string; data: unknown }
  | { type: 'runs'; epoch: number; runs: Run[] }
  | { type: 'tasks'; epoch: number; tasks: Task[] }
  | { type: 'approvals'; epoch: number; approvals: Approval[] }
  | { type: 'logins'; epoch: number; requests: LoginRequest[] }
  | { type: 'handoffs'; epoch: number; handoffs: Handoff[] }
  | { type: 'asks'; epoch: number; asks: Ask[] }
  | { type: 'reset' };

export const initialChatState: ChatState = { threads: {}, epoch: 0, approvals: {}, logins: {}, handoffs: {}, asks: {}, roomRuns: [] };

export const emptyThread: Thread = { messages: [], live: {}, tasks: {}, loaded: false, error: null, ended: [] };

/** 이벤트 채널의 데이터. 모든 이벤트에 botId·runId가 붙는다. */
type EventData = {
  botId: string;
  runId: number;
  roomId?: number;
  message?: Message | string;
  text?: string;
  run?: Run;
  task?: Task;
  approval?: Approval;
  request?: unknown;
  login?: unknown;
  handoff?: unknown;
  ask?: unknown;
};

export function reduce(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'loaded':
      // reset 전에 보낸 요청의 응답이면 버린다. loaded가 false로 남아 화면이 다시 읽는다.
      if (action.epoch !== state.epoch) return state;
      return update(state, action.botId, (t) => ({ ...t, loaded: true, messages: merge(t.messages, action.messages) }));
    case 'event':
      return onEvent(state, action.name, action.data);
    case 'runs': {
      if (action.epoch !== state.epoch) return state;
      // 도는 실행 목록을 덮어쓰지 않고 합친다. reset 뒤 이벤트가 만든 live는 그대로 두고(이벤트가 더 새롭다),
      // 이벤트로 이미 끝난 실행은 다시 넣지 않는다. 합친 뒤에는 ended가 더 필요 없어 비운다.
      let next = mapThreads(state, (t) => ({ ...t, ended: [] }));
      const rooms = action.runs.filter((r) => r.roomId != null).map((r) => r.id);
      if (rooms.length) next = { ...next, roomRuns: addRoomRuns(next.roomRuns, rooms) };
      for (const run of action.runs) {
        if (run.roomId != null) continue;
        const t = state.threads[run.botId];
        if (t?.live[run.id] || t?.ended.includes(run.id)) continue;
        next = update(next, run.botId, (t) => ({ ...t, live: { ...t.live, [run.id]: { text: '', status: run.status } } }));
      }
      return next;
    }
    case 'tasks': {
      if (action.epoch !== state.epoch) return state;
      // 진행 중인 할 일 목록도 같은 규칙으로 합친다. reset 뒤 이벤트로 받은 할 일이 있으면 그쪽이 더 새롭다.
      // 할 일은 실시간 task 이벤트처럼 일을 맡긴 봇(fromBotId)의 대화에 둔다.
      let next = state;
      for (const task of action.tasks) {
        if (state.threads[task.fromBotId]?.tasks[task.id]) continue;
        next = update(next, task.fromBotId, (t) => ({ ...t, tasks: { ...t.tasks, [task.id]: task } }));
      }
      return next;
    }
    case 'approvals': {
      // 승인 목록이나 결정 응답. 그 사이 reset이 있었으면 정해진 상태(승인·거절·만료)만 받는다(바뀌지 않는 사실이라서).
      const fresh = action.epoch === state.epoch;
      let approvals = state.approvals;
      for (const a of action.approvals) approvals = upsertApproval(approvals, a, runOwner(state, a.runId), fresh);
      return approvals === state.approvals ? state : { ...state, approvals };
    }
    case 'logins': {
      // 로그인 요청 목록이나 답·거절 응답. 승인과 같은 규칙: reset 전 응답이면 끝난 상태만 받는다.
      const fresh = action.epoch === state.epoch;
      let logins = state.logins;
      for (const r of action.requests) logins = upsertLogin(logins, r, fresh);
      return logins === state.logins ? state : { ...state, logins };
    }
    case 'handoffs': {
      // 넘겨받기 목록이나 잡기·돌려주기 응답. 같은 규칙: reset 전 응답이면 끝난 상태만 받는다.
      const fresh = action.epoch === state.epoch;
      let handoffs = state.handoffs;
      for (const h of action.handoffs) handoffs = upsertHandoff(handoffs, h, fresh);
      return handoffs === state.handoffs ? state : { ...state, handoffs };
    }
    case 'asks': {
      // 묻기 카드 목록이나 답하기 응답. 같은 규칙: reset 전 응답이면 끝난 상태만 받는다.
      const fresh = action.epoch === state.epoch;
      let asks = state.asks;
      for (const a of action.asks) asks = upsertAsk(asks, a, fresh);
      return asks === state.asks ? state : { ...state, asks };
    }
    case 'reset': {
      // 끊긴 사이 무엇이 바뀌었는지 모르니 도는 실행, 끝나지 않은 할 일, 기다리는 승인을 지우고, 끝나지 않은 로그인 요청은 숨긴다
      // (본 기록은 남겨 REST가 끝난 상태를 주면 원래 카드에 보인다). REST 응답(runs·tasks·approvals·logins)이 다시 채운다.
      const next = mapThreads(state, (t) => ({ ...t, loaded: false, live: {}, ended: [], tasks: finishedTasks(t.tasks) }));
      return {
        ...next,
        epoch: state.epoch + 1,
        approvals: dropPending(state.approvals),
        logins: dropActive(state.logins),
        handoffs: dropOpen(state.handoffs),
        asks: dropPendingAsks(state.asks),
      };
    }
  }
}

function onEvent(state: ChatState, name: string, raw: unknown): ChatState {
  if (!raw || typeof raw !== 'object') return state;
  const d = raw as EventData;
  if (typeof d.botId !== 'string') return state;
  // 단톡방 실행: 실행 id를 기억하고, 그 실행(또는 roomId가 붙은 이벤트)의 글 조각·결과·오류는 1:1 대화에 넣지 않는다
  // (승인·할 일·로그인 요청·로그인 멈춤은 받는다. 단톡방 봇도 사용자 답을 기다린다).
  if (name === 'run' && d.run && d.run.roomId != null) {
    const ended = d.run.status === 'done' || d.run.status === 'failed';
    const roomRuns = ended ? state.roomRuns.filter((id) => id !== d.run?.id) : addRoomRuns(state.roomRuns, [d.run.id]);
    return { ...state, roomRuns };
  }
  if (!ROOM_PASS.has(name) && (typeof d.roomId === 'number' || state.roomRuns.includes(d.runId))) return state;
  switch (name) {
    case 'job': {
      // 작업 진행 이벤트에는 메시지가 없다. 결과 보고는 대화 실행과 별개다.
      const message = d.message;
      if (!message || typeof message !== 'object') return state;
      return update(state, d.botId, (t) => ({ ...t, messages: merge(t.messages, [message]) }));
    }
    case 'user':
      if (!d.message || typeof d.message !== 'object') return state;
      return update(state, d.botId, (t) => ({ ...t, error: null, messages: merge(t.messages, [d.message as Message]) }));
    case 'done':
      if (!d.message || typeof d.message !== 'object') return state;
      return update(state, d.botId, (t) => ({
        ...t,
        messages: merge(t.messages, [d.message as Message]),
        live: without(t.live, d.runId),
        ended: addEnded(t.ended, d.runId),
      }));
    case 'text':
      return update(state, d.botId, (t) => ({
        ...t,
        live: { ...t.live, [d.runId]: { text: (t.live[d.runId]?.text ?? '') + (d.text ?? ''), status: 'running' } },
      }));
    case 'run': {
      const run = d.run;
      if (!run) return state;
      return update(state, d.botId, (t) => {
        if (run.status === 'done' || run.status === 'failed') return { ...t, live: without(t.live, run.id), ended: addEnded(t.ended, run.id) };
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
    case 'approval': {
      // 승인을 만들 때와 정해지거나 만료될 때 온다. 카드는 실행을 시작한 봇(d.botId)의 대화에 뜬다.
      const approvals = upsertApproval(state.approvals, d.approval as Approval, d.botId);
      return approvals === state.approvals ? state : { ...state, approvals };
    }
    case 'login_request': {
      // 로그인 요청이 생길 때와 상태가 바뀔 때마다 온다(값은 없다). 카드는 요청한 봇의 대화에 뜬다.
      const logins = upsertLogin(state.logins, d.request);
      return logins === state.logins ? state : { ...state, logins };
    }
    case 'login_blocked': {
      // 같은 사이트가 연속으로 실패해 멈췄다. 그 사이트 카드에 멈춤 안내를 띄운다.
      const logins = markBlocked(state.logins, d.login);
      return logins === state.logins ? state : { ...state, logins };
    }
    case 'browser_handoff': {
      // 넘겨받기를 요청할 때와 상태가 바뀔 때마다 온다. 카드는 요청한 봇의 대화와 승인 화면에 뜬다.
      const handoffs = upsertHandoff(state.handoffs, d.handoff);
      return handoffs === state.handoffs ? state : { ...state, handoffs };
    }
    case 'ask': {
      // 묻기 카드를 만들 때와 답할 때 온다. 카드는 물은 봇의 대화에 뜬다.
      const asks = upsertAsk(state.asks, d.ask);
      return asks === state.asks ? state : { ...state, asks };
    }
    default:
      // 아직 모르는 이벤트는 무시한다.
      return state;
  }
}

/** 단톡방 실행에서 와도 받는 이벤트 */
const ROOM_PASS = new Set(['approval', 'task', 'login_request', 'login_blocked', 'ask']);

function update(state: ChatState, botId: string, fn: (t: Thread) => Thread): ChatState {
  return { ...state, threads: { ...state.threads, [botId]: fn(state.threads[botId] ?? emptyThread) } };
}

/** 실행을 시작한 봇. 지금 도는 실행 목록에서 찾는다(REST 승인 목록에는 대화 봇이 없다). */
function runOwner(state: ChatState, runId: number): string | null {
  for (const [botId, t] of Object.entries(state.threads)) if (t.live[runId]) return botId;
  return null;
}

function mapThreads(state: ChatState, fn: (t: Thread) => Thread): ChatState {
  return { ...state, threads: Object.fromEntries(Object.entries(state.threads).map(([id, t]) => [id, fn(t)])) };
}

/** 기억할 방 실행은 최근 50개까지(끝난 실행은 run 이벤트로 빠진다) */
function addRoomRuns(list: number[], ids: number[]): number[] {
  const add = ids.filter((id) => !list.includes(id));
  return add.length ? [...list, ...add].slice(-50) : list;
}

function addEnded(ended: number[], runId: number): number[] {
  return typeof runId !== 'number' || ended.includes(runId) ? ended : [...ended, runId];
}

/** 끝난 할 일만 남긴다. 끝난 할 일은 더 바뀌지 않는다. */
function finishedTasks(tasks: Record<number, Task>): Record<number, Task> {
  return Object.fromEntries(Object.entries(tasks).filter(([, k]) => k.status === 'done' || k.status === 'failed'));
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

/** 보내기 실패를 화면에 보일 모양. limit이면 하루 사용 한도를 다 써서 거절된 것이다(사용량 화면으로 가는 길을 함께 보인다). */
export type SendFailure = { message: string; limit: boolean };

/**
 * 보내기 오류 → 보일 말. 서버 오류(ApiError: code·message)는 서버 문구를 그대로 쓴다.
 * 하루 한도를 넘으면 서버가 스트림을 열기 전에 429 daily_limit로 거절한다(server/src/modules/chat/routes.ts의 chat.admit).
 */
export function sendFailure(e: unknown): SendFailure {
  const code = e instanceof Error ? (e as Error & { code?: unknown }).code : undefined;
  if (typeof code !== 'string') return { message: '보내지 못했어요.', limit: false };
  return { message: (e as Error).message || '보내지 못했어요.', limit: code === 'daily_limit' };
}
