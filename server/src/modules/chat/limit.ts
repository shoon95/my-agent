/** 동시에 도는 작업을 max개로 막는다. 기다리는 작업은 들어온 순서대로 들어간다. */
export class Limit {
  private active = 0;
  private readonly waiting: (() => void)[] = [];
  private readonly max: number;

  constructor(max: number) {
    this.max = max;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active < this.max) this.active += 1;
    else await new Promise<void>((resolve) => this.waiting.push(resolve));
    try {
      return await fn();
    } finally {
      // 기다리는 작업이 있으면 자리를 그대로 넘긴다.
      const next = this.waiting.shift();
      if (next) next();
      else this.active -= 1;
    }
  }
}
