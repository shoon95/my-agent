import { request } from '@/shared/api/client';

/**
 * 봇 브라우저 넘겨받기(server/src/modules/browser/handoff.ts의 Handoff·HandoffStatus가 원본).
 * pending(잡기를 기다림) → active(사람이 조작 중) → returned·idle·expired·closed, 또는 pending → denied·expired.
 */
export type HandoffStatus = 'pending' | 'active' | 'returned' | 'denied' | 'idle' | 'expired' | 'closed';

export type Handoff = {
  id: number;
  runId: number | null;
  botId: string;
  /** 봇이 쓴 이유(200자까지). 봇이 쓴 글임을 밝혀 보인다. */
  reason: string;
  /** 요청할 때 탭의 호스트와 페이지 제목(페이지가 정한 글이라 참고로만) */
  site: string;
  title: string;
  status: HandoffStatus;
  createdAt: number;
  /** 이때까지 아무도 잡지 않으면 expired */
  expiresAt: number;
  startedAt: number | null;
  lastInputAt: number | null;
  endedAt: number | null;
};

/** 사람 입력 한 번(handoff.ts의 parseInput). click은 화면 비율(0~1), scroll은 화면 높이 배수(-3~3, 0 아님). */
export type HandoffInput =
  | { type: 'click'; x: number; y: number }
  | { type: 'text'; text: string }
  | { type: 'key'; key: HandoffKey }
  | { type: 'scroll'; dy: number };

/** 누를 수 있는 키(handoff.ts의 HANDOFF_KEYS) */
export const HANDOFF_KEYS = [
  'Enter', 'Backspace', 'Delete', 'Tab', 'Escape', 'Home', 'End', 'PageUp', 'PageDown',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
] as const;
export type HandoffKey = (typeof HANDOFF_KEYS)[number];

/** 화면 SSE의 frame 이벤트(browser/routes.ts): JPEG base64와 크기. 화면이 바뀔 때만 온다. */
export type ScreenFrame = { data: string; width: number; height: number; at: number };

const post = (token: string, id: number, what: string, body?: unknown) =>
  request<{ handoff: Handoff }>(`/v1/browser/handoffs/${id}/${what}`, { method: 'POST', token, body });

/**
 * 경로는 server/src/modules/browser/routes.ts가 원본이다.
 * 오류: 404 not_found, 409 already_decided(이미 시작했거나 끝남)·not_active(잡기 전)·handoff_busy(다른 것을 조작 중),
 * input은 400 bad_input·input_failed도 있다.
 */
export const handoffsApi = {
  list: (token: string, status?: HandoffStatus) =>
    request<{ handoffs: Handoff[] }>(`/v1/browser/handoffs${status ? `?status=${status}` : ''}`, { token }),
  start: (token: string, id: number) => post(token, id, 'start'),
  input: (token: string, id: number, input: HandoffInput) => post(token, id, 'input', input),
  done: (token: string, id: number) => post(token, id, 'done'),
  deny: (token: string, id: number) => post(token, id, 'deny'),
  /** 화면 SSE 주소(active일 때만 열린다). 끝나면 end: { handoff }를 보내고 닫는다. */
  screenPath: (id: number) => `/v1/browser/handoffs/${id}/screen`,
};
