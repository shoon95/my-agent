export type HubEvent = { id: string; type: string; data: unknown };

/**
 * 한 회원의 실시간 이벤트 통로. 최근 이벤트를 메모리에 두고, 다시 연결한 기기에 놓친 것만 다시 보낸다.
 * id는 `${epoch}-${seq}`다. epoch는 허브를 만들 때 정해지므로 서버가 다시 뜨면 예전 id는 모르는 id가 된다.
 */
export class EventHub {
  private readonly epoch = Date.now().toString(36);
  private seq = 0;
  private readonly buffer: HubEvent[] = [];
  private readonly bufferSize: number;
  private readonly listeners = new Set<(e: HubEvent) => void>();

  constructor(opts: { bufferSize?: number } = {}) {
    this.bufferSize = opts.bufferSize ?? 1000;
  }

  /** 마지막으로 낸 이벤트 위치. 'reset'을 보낼 때 이 id를 붙이면 다음 연결은 여기서부터 이어진다. */
  get lastId(): string {
    return `${this.epoch}-${this.seq}`;
  }

  /** 지금 붙어 있는 연결 수. 0이면 앱이 이벤트 채널을 듣고 있지 않다(푸시로 알린다). */
  get listenerCount(): number {
    return this.listeners.size;
  }

  publish(type: string, data: unknown): HubEvent {
    this.seq += 1;
    const e = { id: `${this.epoch}-${this.seq}`, type, data };
    this.buffer.push(e);
    if (this.buffer.length > this.bufferSize) this.buffer.shift();
    for (const fn of this.listeners) {
      try {
        fn(e);
      } catch {
        // 한 연결의 오류가 다른 연결이나 대화를 멈추지 않는다.
      }
    }
    return e;
  }

  /**
   * 새 이벤트를 받기 시작한다. replay는 lastEventId 뒤에 놓친 이벤트다.
   * id가 없으면 []다(앱이 REST로 먼저 상태를 읽는다). 모르는 id·지난 id면 'reset'이다(앱이 REST로 다시 읽어야 한다).
   */
  subscribe(
    lastEventId: string | undefined,
    fn: (e: HubEvent) => void,
  ): { replay: HubEvent[] | 'reset'; unsubscribe(): void } {
    this.listeners.add(fn);
    return { replay: this.since(lastEventId), unsubscribe: () => this.listeners.delete(fn) };
  }

  private since(lastEventId: string | undefined): HubEvent[] | 'reset' {
    if (lastEventId === undefined) return [];
    const m = /^([0-9a-z]+)-(\d+)$/.exec(lastEventId);
    if (!m || m[1] !== this.epoch) return 'reset';
    const missed = this.seq - Number(m[2]);
    if (missed < 0 || missed > this.buffer.length) return 'reset';
    return this.buffer.slice(this.buffer.length - missed);
  }
}
