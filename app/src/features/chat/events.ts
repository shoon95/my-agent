import { SseParser, type SseEvent } from '../../shared/api/sse.ts';

type Reader = { read(): Promise<{ done: boolean; value?: Uint8Array }> };
/** expo/fetch와 같은 모양. 테스트에서는 가짜를 넣는다. */
export type StreamFetch = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; body: { getReader(): Reader } | null }>;

export const MIN_RETRY_MS = 1000;
export const MAX_RETRY_MS = 30_000;

export type EventStreamOptions = {
  url: string;
  token: string;
  fetch: StreamFetch;
  onEvent: (name: string, data: unknown) => void;
  /** 놓친 이벤트를 이어 받을 수 없을 때(처음 연결, 서버의 reset). REST로 상태를 다시 읽어야 한다. */
  onReset: () => void;
  /** 세션이 끝났다(401). 다시 연결하지 않는다. */
  onUnauthorized: () => void;
  wait?: (ms: number) => Promise<void>;
};

/**
 * 회원 이벤트 채널(GET /v1/events)에 한 연결을 열어 둔다. 끊기면 마지막 id를 Last-Event-ID로 보내며
 * 1초부터 두 배씩(최대 30초) 기다렸다 다시 연결한다. 이벤트를 하나라도 받으면 기다림을 1초로 되돌린다.
 */
export class EventStream {
  private readonly o: EventStreamOptions;
  private lastId: string | null = null;
  private delay = MIN_RETRY_MS;
  private stopped = false;
  private abort: AbortController | null = null;

  constructor(o: EventStreamOptions) {
    this.o = o;
  }

  start(): void {
    void this.loop();
  }

  stop(): void {
    this.stopped = true;
    this.abort?.abort();
  }

  private async loop() {
    const wait = this.o.wait ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
    while (!this.stopped) {
      const status = await this.connect();
      if (this.stopped) return;
      if (status === 401) {
        this.stopped = true;
        this.o.onUnauthorized();
        return;
      }
      await wait(this.delay);
      this.delay = Math.min(this.delay * 2, MAX_RETRY_MS);
    }
  }

  /** 한 번 연결해서 끊길 때까지 읽는다. HTTP 상태를 돌려준다(연결하지 못하면 0). */
  private async connect(): Promise<number> {
    const abort = new AbortController();
    this.abort = abort;
    const headers: Record<string, string> = { accept: 'text/event-stream', authorization: `Bearer ${this.o.token}` };
    if (this.lastId) headers['last-event-id'] = this.lastId;
    try {
      // 웹의 expo/fetch는 브라우저 fetch 그대로라 객체 메서드로 부르면 Illegal invocation이 난다.
      const fetch = this.o.fetch;
      const res = await fetch(this.o.url, { headers, signal: abort.signal });
      // 연결하는 사이 stop()이 불렸으면(로그아웃, 회원 바뀜) 아무것도 알리지 않는다.
      if (this.stopped) return 0;
      if (!res.ok || !res.body) return res.status;
      // 이어 받을 위치가 없으면 연결한 뒤 REST로 읽어야 그 사이 이벤트를 놓치지 않는다.
      if (!this.lastId) this.o.onReset();
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const parser = new SseParser();
      while (!this.stopped) {
        const { done, value } = await reader.read();
        if (done || this.stopped) break;
        for (const e of parser.push(decoder.decode(value, { stream: true }))) this.handle(e);
      }
      return res.status;
    } catch {
      return 0;
    } finally {
      abort.abort();
    }
  }

  private handle(e: SseEvent) {
    if (e.id) this.lastId = e.id;
    this.delay = MIN_RETRY_MS;
    if (e.event === 'reset') this.o.onReset();
    else this.o.onEvent(e.event, e.data);
  }
}
