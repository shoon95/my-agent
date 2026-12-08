import type {
  AgentEvent,
  AgentRunner,
  Decision,
  GateCall,
  RunOptions,
} from '../src/adapters/claude/runner.ts';

/** 테스트용 가짜 봇. 받은 요청을 기록하고, 정해 둔 이벤트를 차례로 돌려준다. */
export class FakeRunner implements AgentRunner {
  calls: RunOptions[] = [];
  next: (opts: RunOptions, n: number) => AgentEvent[] = (opts, n) => [
    { type: 'text', text: '안녕' },
    { type: 'text', text: '하세요' },
    {
      type: 'done',
      sessionId: `s-${n}`,
      text: `답:${userText(opts.prompt)}`,
      model: 'claude-sonnet-test',
      costUsd: 0.01,
      usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2 },
    },
  ];
  /** 각 이벤트 사이에 기다릴 ms(동시 요청 순서 시험용) */
  delayMs = 0;
  /** 있으면 gate를 받은 실행에서 첫 이벤트 뒤에 이 도구 호출로 opts.gate를 부르고 답을 decisions에 남긴다. */
  gateCall?: Omit<GateCall, 'toolUseId'>;
  decisions: Decision[] = [];

  async *run(opts: RunOptions): AsyncIterable<AgentEvent> {
    this.calls.push(opts);
    const n = this.calls.length;
    for (const [i, e] of this.next(opts, n).entries()) {
      if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
      yield e;
      if (i === 0 && this.gateCall && opts.gate) {
        this.decisions.push(await opts.gate({ toolUseId: `g-${n}`, ...this.gateCall }));
      }
    }
  }
}

/** 앞에 붙은 <맥락> 블록을 떼고 사용자가 보낸 글만 */
export function userText(prompt: string): string {
  return prompt.split('</맥락>\n\n').pop() ?? prompt;
}
