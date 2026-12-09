import { SseParser } from '../../shared/api/sse.ts';
import type { StreamFetch } from '../chat/events.ts';
import type { Handoff, HandoffInput, HandoffKey, ScreenFrame } from './api.ts';

/** 서버 시간 규칙(handoff.ts의 HANDOFF_IDLE_MS·HANDOFF_MAX_HOLD_MS): 1분 무입력이면 idle, 잡고 10분이면 expired */
export const HANDOFF_IDLE_MS = 60_000;
export const HANDOFF_MAX_HOLD_MS = 10 * 60_000;

type Size = { width: number; height: number };

/**
 * 화면 상자(box) 안에 비율을 지켜 맞춘(contain) 프레임 위를 누른 점 → 페이지 비율 좌표(0~1).
 * 상자와 프레임 비율이 달라 생긴 여백을 누르면 null(보내지 않는다).
 */
export function toRatio(point: { x: number; y: number }, box: Size, frame: Size): { x: number; y: number } | null {
  if (box.width <= 0 || box.height <= 0 || frame.width <= 0 || frame.height <= 0) return null;
  const scale = Math.min(box.width / frame.width, box.height / frame.height);
  const w = frame.width * scale;
  const h = frame.height * scale;
  const x = (point.x - (box.width - w) / 2) / w;
  const y = (point.y - (box.height - h) / 2) / h;
  // 가장자리를 누를 때 생기는 아주 작은 오차는 안으로 넣는다.
  const near = (v: number) => v >= -0.005 && v <= 1.005;
  if (!near(x) || !near(y)) return null;
  const clamp = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 10_000) / 10_000;
  return { x: clamp(x), y: clamp(y) };
}

/** 폰 폭에 맞춘 프레임 높이. 너무 길면 maxHeight로 자른다(그때는 contain 여백이 생기고 toRatio가 처리한다). */
export function fitHeight(width: number, frame: Size | null, maxHeight: number): number {
  if (!frame || frame.width <= 0) return Math.min(width * 0.75, maxHeight);
  return Math.min((width * frame.height) / frame.width, maxHeight);
}

const MAX_TEXT = 500;

/** 넘겨받기 화면의 키 버튼(보낼 키와 보일 이름) */
export const KEY_BUTTONS: { key: HandoffKey; label: string }[] = [
  { key: 'Enter', label: 'Enter' },
  { key: 'Backspace', label: '지우기' },
  { key: 'Tab', label: 'Tab' },
  { key: 'Escape', label: 'Esc' },
  { key: 'ArrowLeft', label: '왼쪽' },
  { key: 'ArrowUp', label: '위' },
  { key: 'ArrowDown', label: '아래' },
  { key: 'ArrowRight', label: '오른쪽' },
];

/** 글 입력 검사(서버 parseInput과 같은 한도). 맞으면 보낼 입력, 아니면 이유(글은 넣지 않는다). */
export function textInput(text: string): { input: HandoffInput } | { error: string } {
  if (!text) return { error: '보낼 글을 넣어 주세요.' };
  if (text.length > MAX_TEXT) return { error: `한 번에 ${MAX_TEXT}자까지 보낼 수 있어요.` };
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 줄바꿈·탭은 키 버튼으로 보낸다.
  if (/[\u0000-\u001f\u007f]/.test(text)) return { error: '줄바꿈·탭은 아래 키 버튼으로 보내 주세요.' };
  return { input: { type: 'text', text } };
}

/** 봇에게 돌아가기까지 남은 초: 1분 무입력과 조작 10분 상한 중 먼저 오는 것 */
export function secondsLeft(h: Pick<Handoff, 'startedAt' | 'lastInputAt'>, now: number): { idle: number; hold: number } {
  const last = h.lastInputAt ?? h.startedAt ?? now;
  // 서버와 기기 시계가 조금 달라도 상한보다 크게 보이지 않게 자른다.
  const left = (end: number, max: number) => Math.min(max / 1000, Math.max(0, Math.ceil((end - now) / 1000)));
  const idle = left(last + HANDOFF_IDLE_MS, HANDOFF_IDLE_MS);
  const hold = left((h.startedAt ?? now) + HANDOFF_MAX_HOLD_MS, HANDOFF_MAX_HOLD_MS);
  return { idle, hold };
}

/** 남은 시간 경고: 무입력과 조작 상한 중 먼저 오는 쪽이 15초 이하 */
export const warnSoon = ({ idle, hold }: { idle: number; hold: number }) => Math.min(idle, hold) <= 15;

/** 화면 스트림이 이 상태로 끊기면 조작이 이미 끝났다(없음·조작 중 아님). 다시 열지 않고 상태를 다시 읽는다. */
export const screenGone = (status: number) => status === 404 || status === 409;

/** 입력이 이 오류로 거절되면 조작이 이미 끝났다. 상태를 다시 읽어 끝난 화면으로 바꾼다. */
export const inputGone = (code: string | null) => code === 'not_active' || code === 'not_found';

/** 서버 오류 코드 → 보일 말. 서버 글을 그대로 보이지 않는다(입력 글이 섞일 일이 없게). */
export function handoffError(code: string | null): string {
  switch (code) {
    case 'not_active':
      return '아직 잡지 않았거나 이미 끝난 조작이에요.';
    case 'already_decided':
      return '이미 시작했거나 끝난 요청이에요.';
    case 'handoff_busy':
      return '이미 조작 중인 브라우저가 있어요. 그쪽을 먼저 돌려주세요.';
    case 'bad_input':
      return '보낼 수 없는 입력이에요.';
    case 'input_failed':
      return '브라우저에 넣지 못했어요. 다시 해 주세요.';
    case 'not_found':
      return '없는 요청이에요.';
    case 'offline':
      return '서버에 연결하지 못했어요.';
    default:
      return '처리하지 못했어요. 다시 해 주세요.';
  }
}

export const errorCode = (e: unknown) => (e && typeof e === 'object' && 'code' in e && typeof e.code === 'string' ? e.code : null);

export function isFrame(x: unknown): x is ScreenFrame {
  const f = x as Partial<ScreenFrame> | null;
  return !!f && typeof f.data === 'string' && typeof f.width === 'number' && typeof f.height === 'number';
}

/**
 * 넘겨받기 화면(SSE)을 한 번 연다. 이벤트 채널과 같은 방식(expo/fetch 스트림 + SseParser)이고 다시 잇지 않는다.
 * 끝나면 end(서버가 끝냄) 또는 drop(끊김, HTTP 상태; 연결 못 하면 0)을 한 번 부른다. stop()을 부른 뒤에는 아무것도 부르지 않는다.
 */
export function openScreen(o: {
  url: string;
  token: string;
  fetch: StreamFetch;
  frame: (f: ScreenFrame) => void;
  end: (handoff: unknown) => void;
  drop: (status: number) => void;
}): () => void {
  const abort = new AbortController();
  let stopped = false;
  let ended = false;
  void (async () => {
    let status = 0;
    try {
      const fetch = o.fetch;
      const res = await fetch(o.url, { headers: { accept: 'text/event-stream', authorization: `Bearer ${o.token}` }, signal: abort.signal });
      status = res.status;
      if (res.ok && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        const parser = new SseParser();
        while (!stopped && !ended) {
          const { done, value } = await reader.read();
          if (done) break;
          for (const e of parser.push(decoder.decode(value, { stream: true }))) {
            if (stopped) break;
            if (e.event === 'frame' && isFrame(e.data)) o.frame(e.data);
            else if (e.event === 'end') {
              ended = true;
              o.end((e.data as { handoff?: unknown } | null)?.handoff);
            }
          }
        }
      }
    } catch {
      // 끊김은 아래에서 drop으로 알린다.
    } finally {
      abort.abort();
    }
    if (!stopped && !ended) o.drop(status);
  })();
  return () => {
    stopped = true;
    abort.abort();
  };
}

/**
 * 입력을 순서대로 하나씩 보내는 줄. 실패한 입력이 있었는지 flush가 알려 준다(돌려주기 전에 확인하려고).
 * flush는 실패를 한 번 알리면 지운다(사용자가 그대로 다시 돌려주기를 고를 수 있게).
 */
export function inputQueue() {
  let tail: Promise<void> = Promise.resolve();
  let failed = false;
  let gen = 0;
  return {
    /** send는 실패하면 false를 돌려준다(예외도 실패로 센다). cancel 뒤에는 아직 보내기 시작하지 않은 입력을 보내지 않고 실패로 센다. */
    push(send: () => Promise<boolean>) {
      const at = gen;
      tail = tail.then(() =>
        (at === gen ? send() : Promise.resolve(false)).then(
          (ok) => {
            if (!ok) failed = true;
          },
          () => {
            failed = true;
          },
        ),
      );
    },
    /** 아직 보내기 시작하지 않은 입력을 버린다(화면이 끊기거나 다른 기기로 넘어갔을 때). 다시 연결해도 보내지 않는다. */
    cancel() {
      gen += 1;
    },
    /** 보낸 입력이 모두 끝나면 모두 성공했는지 */
    async flush(): Promise<boolean> {
      await tail;
      const ok = !failed;
      failed = false;
      return ok;
    },
  };
}

/**
 * 화면 스트림의 end를 어떻게 볼지. 넘겨받기가 아직 열려 있으면 다른 화면(다른 기기·탭)에서 같은 요청을 연 것이다.
 * 이때는 멈춘 화면을 누르지 못하게 하고 다시 연결을 보인다. 끝난 상태면 화면이 그 상태로 바뀐다.
 */
export function screenEnd(handoff: unknown): 'elsewhere' | 'ended' {
  const h = handoff as { status?: unknown } | null | undefined;
  return h && (h.status === 'pending' || h.status === 'active') ? 'elsewhere' : 'ended';
}
