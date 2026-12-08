import type { AgentEvent, AgentRunner, RunOptions } from '../src/agent/runner.ts';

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

  async *run(opts: RunOptions): AsyncIterable<AgentEvent> {
    this.calls.push(opts);
    for (const e of this.next(opts, this.calls.length)) {
      if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
      yield e;
    }
  }
}

/** 앞에 붙은 <맥락> 블록을 떼고 사용자가 보낸 글만 */
export function userText(prompt: string): string {
  return prompt.split('</맥락>\n\n').pop() ?? prompt;
}
