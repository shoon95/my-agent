import { fetch as streamFetch } from 'expo/fetch';
import { API_URL, ApiError, request } from '@/shared/api/client';
import { SseParser } from '@/shared/api/sse';

export type Message = { id: number; role: 'user' | 'assistant'; text: string; botId: string; createdAt: number };
/** botId는 일을 맡은 봇, fromBotId는 일을 맡긴 봇(할 일이 보이는 대화). result는 끝난 일의 결과(4000자까지). */
export type Task = { id: number; botId: string; fromBotId: string; title: string; status: 'running' | 'waiting_approval' | 'done' | 'failed'; result: string | null; createdAt: number; updatedAt: number };
export type RunStatus = 'queued' | 'running' | 'done' | 'failed';
/** 봇 대화 한 번(사용자 메시지 하나에 답하기)의 진행 상태. roomId가 있으면 단톡방에서 돈 실행이다. */
export type Run = { id: number; botId: string; status: RunStatus; roomId?: number | null };

export const chatApi = {
  messages: (token: string, botId: string) =>
    request<{ messages: Message[] }>(`/v1/bots/${botId}/messages?limit=100`, { token }),
  runs: (token: string) => request<{ runs: Run[] }>('/v1/runs', { token }),
  /** status를 비우면 모든 할 일(최근 것부터 limit개) */
  tasks: (token: string, status?: Task['status'], limit = 50) =>
    request<{ tasks: Task[] }>(`/v1/tasks?limit=${limit}${status ? `&status=${status}` : ''}`, { token }),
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
