import { fetch as streamFetch } from 'expo/fetch';
import { SseParser } from './sse';

/** 서버 주소는 빌드할 때 넣는다(.env의 EXPO_PUBLIC_API_URL). 회원은 주소를 입력하지 않는다. */
export const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://10.0.2.2:8787';

export type User = { id: number; email: string; name: string };
export type Message = { id: number; role: 'user' | 'assistant'; text: string; botId: string; createdAt: number };
/** botId는 일을 맡은 봇, fromBotId는 일을 맡긴 봇(할 일이 보이는 대화) */
export type Task = { id: number; botId: string; fromBotId: string; title: string; status: 'running' | 'waiting_approval' | 'done' | 'failed'; createdAt: number };
export type RunStatus = 'queued' | 'running' | 'done' | 'failed';
/** 봇 대화 한 번(사용자 메시지 하나에 답하기)의 진행 상태 */
export type Run = { id: number; botId: string; status: RunStatus };
export type Bot = { id: string; name: string; title: string; description: string };

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, init: { method?: string; body?: unknown; token?: string | null } = {}) {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method: init.method ?? 'GET',
      headers: {
        'content-type': 'application/json',
        ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new ApiError(0, 'offline', '서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.');
  }
  const json = (await res.json().catch(() => ({}))) as { error?: { code: string; message: string } } & T;
  if (!res.ok) {
    throw new ApiError(res.status, json.error?.code ?? 'unknown', json.error?.message ?? '요청이 실패했어요.');
  }
  return json as T;
}

export type AuthResult = { user: User; token: string };

export const api = {
  signup: (body: { email: string; password: string; name: string; signupCode: string; device: string }) =>
    request<AuthResult>('/v1/auth/signup', { method: 'POST', body }),
  login: (body: { email: string; password: string; device: string }) =>
    request<AuthResult>('/v1/auth/login', { method: 'POST', body }),
  logout: (token: string) => request<{ ok: true }>('/v1/auth/logout', { method: 'POST', token }),
  me: (token: string) => request<{ user: User }>('/v1/me', { token }),
  bots: (token: string) => request<{ bots: Bot[] }>('/v1/bots', { token }),
  messages: (token: string, botId: string) =>
    request<{ messages: Message[] }>(`/v1/bots/${botId}/messages?limit=100`, { token }),
  updateBot: (token: string, botId: string, body: Partial<Pick<Bot, 'name'>>) =>
    request<{ bot: Bot }>(`/v1/bots/${botId}`, { method: 'PATCH', body, token }),
  runs: (token: string) => request<{ runs: Run[] }>('/v1/runs', { token }),
  tasks: (token: string, status: Task['status']) => request<{ tasks: Task[] }>(`/v1/tasks?status=${status}`, { token }),
  sendChat,
};

/**
 * 봇에게 메시지를 보낸다. 서버가 메시지를 저장했다는 user 이벤트까지만 읽고 응답 본문을 닫는다.
 * 답은 이벤트 채널(/v1/events)로 받는다. 본문을 닫아도 서버는 답을 끝까지 만든다.
 */
async function sendChat(token: string, botId: string, text: string): Promise<Message> {
  let res: Awaited<ReturnType<typeof streamFetch>>;
  try {
    res = await streamFetch(`${API_URL}/v1/bots/${botId}/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream', authorization: `Bearer ${token}` },
      body: JSON.stringify({ text }),
    });
  } catch {
    throw new ApiError(0, 'offline', '서버에 연결하지 못했어요.');
  }
  if (!res.ok || !res.body) {
    const json = (await res.json().catch(() => ({}))) as { error?: { code: string; message: string } };
    throw new ApiError(res.status, json.error?.code ?? 'unknown', json.error?.message ?? '보내지 못했어요.');
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const parser = new SseParser();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      for (const e of parser.push(decoder.decode(value, { stream: true }))) {
        if (e.event === 'user') return e.data as Message;
        if (e.event === 'error') throw new ApiError(res.status, 'chat', (e.data as { message: string }).message);
      }
    }
  } catch (e) {
    if (e instanceof ApiError) throw e;
  } finally {
    reader.cancel().catch(() => {});
  }
  throw new ApiError(0, 'disconnected', '보내지 못했어요. 연결을 확인하고 다시 보내 주세요.');
}
