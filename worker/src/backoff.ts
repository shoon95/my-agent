/**
 * 다시 연결할 때 기다리는 시간. 1초에서 시작해 2배씩 늘리고 30초에서 멈춘다.
 * 여러 컴퓨터가 한꺼번에 몰리지 않게 ±20% 지터를 더한다. 연결되면 reset으로 처음으로 돌린다.
 */
export class Backoff {
  private readonly baseMs: number;
  private readonly maxMs: number;
  private readonly random: () => number;
  private current: number;

  constructor(opts: { baseMs?: number; maxMs?: number; random?: () => number } = {}) {
    this.baseMs = opts.baseMs ?? 1000;
    this.maxMs = opts.maxMs ?? 30_000;
    this.random = opts.random ?? Math.random;
    this.current = this.baseMs;
  }

  /** 이번에 기다릴 시간(ms). 부를 때마다 다음 시간을 늘린다. */
  next(): number {
    const ms = this.current;
    this.current = Math.min(this.current * 2, this.maxMs);
    return Math.round(ms * (0.8 + 0.4 * this.random()));
  }

  reset(): void {
    this.current = this.baseMs;
  }
}
