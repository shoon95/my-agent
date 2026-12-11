/** 테스트용 가짜 시계와 가짜 서버(fetch). */

/** 쌓인 비동기 일(스트림 읽기, fetch 응답)을 흘려보낸다. */
export async function flush(times = 5): Promise<void> {
  for (let i = 0; i < times; i++) await new Promise((r) => setImmediate(r));
}

/** setTimeout을 바꿔 끼우는 가짜 시계. advance로 시간을 앞당긴다. */
export class FakeClock {
  now = 0;
  private seq = 0;
  readonly timers = new Map<number, { at: number; fn: () => void }>();

  setTimeout = (fn: () => void, ms: number): unknown => {
    const id = ++this.seq;
    this.timers.set(id, { at: this.now + ms, fn });
    return id;
  };

  clearTimeout = (id: unknown): void => {
    this.timers.delete(id as number);
  };

  async advance(ms: number): Promise<void> {
    const end = this.now + ms;
    for (;;) {
      await flush();
      let next: [number, { at: number; fn: () => void }] | undefined;
      for (const t of this.timers) if (t[1].at <= end && (!next || t[1].at < next[1].at)) next = t;
      if (!next) break;
      this.timers.delete(next[0]);
      this.now = next[1].at;
      next[1].fn();
    }
    this.now = end;
    await flush();
  }
}

/** 열린 스트림 하나. send로 글을 흘려보내고 close로 서버 쪽에서 닫는다. */
export type FakeStream = { send(text: string): void; close(): void; aborted: boolean };

/** 작업자 경로만 흉내 내는 가짜 서버. */
export class FakeServer {
  calls: { path: string; at: number; body?: unknown; authorization?: string }[] = [];
  streams: FakeStream[] = [];
  streamStatus = 200;
  heartbeatStatus = 200;
  /** true면 스트림 연결이 네트워크 오류로 실패한다. */
  down = false;
  readonly clock = new FakeClock();

  paths(path: string) {
    return this.calls.filter((c) => c.path === path);
  }

  fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    this.calls.push({
      path,
      at: this.clock.now,
      authorization: new Headers(init?.headers).get('authorization') ?? undefined,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    if (path === '/v1/worker/heartbeat')
      return Response.json({ ok: true, serverTime: this.clock.now }, { status: this.heartbeatStatus });
    if (this.down) throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
    if (this.streamStatus !== 200) return Response.json({}, { status: this.streamStatus });
    const enc = new TextEncoder();
    let ctl!: ReadableStreamDefaultController<Uint8Array>;
    const stream: FakeStream = {
      aborted: false,
      send: (text) => ctl.enqueue(enc.encode(text)),
      close: () => ctl.close(),
    };
    const body = new ReadableStream<Uint8Array>({ start: (c) => (ctl = c) });
    init?.signal?.addEventListener('abort', () => {
      stream.aborted = true;
      ctl.error(new DOMException('This operation was aborted', 'AbortError'));
    });
    this.streams.push(stream);
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
}
