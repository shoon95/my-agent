import { fetch as streamFetch } from 'expo/fetch';
import { SseParser } from './sse';

/** 서버 주소는 빌드할 때 넣는다(.env의 EXPO_PUBLIC_API_URL). 회원은 주소를 입력하지 않는다. */
export const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://10.0.2.2:8787';

export type User = { id: number; email: string; name: string };
export type Message = { id: number; role: 'user' | 'assistant'; text: string; botId: string; createdAt: number };
export type Task = { id: number; botId: string; title: string; status: 'running' | 'waiting_approval' | 'done' | 'failed' };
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
  messages: (token: string, botId = 'assistant') =>
    request<{ messages: Message[] }>(`/v1/bots/${botId}/messages?limit=100`, { token }),
  updateBot: (token: string, botId: string, body: Partial<Pick<Bot, 'name'>>) =>
    request<{ bot: Bot }>(`/v1/bots/${botId}`, { method: 'PATCH', body, token }),
};

export type ChatHandlers = {
  onUser?: (m: Message) => void;
  onText?: (text: string) => void;
  onTask?: (t: Task) => void;
  onDone?: (m: Message) => void;
  onError?: (message: string) => void;
};

/** 비서에게 보내고 답을 실시간으로 받는다. 연결이 끊기면 onError를 부른다(서버는 답을 끝까지 기록한다). */
export async function chatStream(token: string, text: string, h: ChatHandlers, botId = 'assistant') {
  let res: Awaited<ReturnType<typeof streamFetch>>;
  try {
    res = await streamFetch(`${API_URL}/v1/bots/${botId}/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream', authorization: `Bearer ${token}` },
      body: JSON.stringify({ text }),
    });
  } catch {
    h.onError?.('서버에 연결하지 못했어요.');
    return;
  }
  if (!res.ok || !res.body) {
    const json = (await res.json().catch(() => ({}))) as { error?: { message: string } };
    h.onError?.(json.error?.message ?? '보내지 못했어요.');
    return;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const parser = new SseParser();
  // done이나 error를 받았는지. 둘 다 없이 연결이 닫히면(서버 재시작, 프록시 끊김) 끊겼다고 알린다.
  let finished = false;
  const handle = (chunk: string) => {
    for (const e of parser.push(chunk)) {
      if (e.event === 'user') h.onUser?.(e.data as Message);
      else if (e.event === 'text') h.onText?.((e.data as { text: string }).text);
      else if (e.event === 'task') h.onTask?.(e.data as Task);
      else if (e.event === 'done') {
        finished = true;
        h.onDone?.(e.data as Message);
      } else if (e.event === 'error') {
        finished = true;
        h.onError?.((e.data as { message: string }).message);
      }
    }
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      handle(decoder.decode(value, { stream: true }));
    }
    handle(decoder.decode());
  } catch {
    // 아래에서 끊김으로 알린다
  }
  if (!finished) h.onError?.(DISCONNECTED);
}

/** 답을 다 받기 전에 연결이 끊겼을 때 안내 */
export const DISCONNECTED = '연결이 끊겼어요. 답은 서버에 남아 있어서 다시 열면 보여요.';
