import { query } from '@anthropic-ai/claude-agent-sdk';

/** 봇 실행 중 바깥으로 알리는 일. SDK 메시지를 이 형태로 줄여서 채팅·기록이 SDK 모양에 묶이지 않게 한다. */
export type AgentEvent =
  | { type: 'text'; text: string }
  | { type: 'tool'; name: string }
  | {
      type: 'done';
      sessionId: string;
      text: string;
      model: string;
      costUsd: number;
      usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number };
    }
  | { type: 'error'; message: string };

export type RunOptions = {
  prompt: string;
  systemPrompt: string;
  model: string;
  /** 이어 갈 대화 세션 id. 없으면 새 대화. */
  resume?: string;
  /** 허용할 도구. 목록에 없는 도구는 거절한다. */
  allowedTools: readonly string[];
  cwd: string;
  /** 한 요청에서 도구를 몇 번까지 쓸지(무한 반복 방지). 기본 20, 판단·추출처럼 한 번에 답하는 일은 1. */
  maxTurns?: number;
  /** false면 대화를 디스크에 남기지 않는다(이어 갈 필요 없는 일회성 판단). */
  persistSession?: boolean;
};

/** 도구 반복 상한 기본값 */
export const DEFAULT_MAX_TURNS = 20;

export interface AgentRunner {
  run(opts: RunOptions): AsyncIterable<AgentEvent>;
}

/** Claude Agent SDK로 실행한다. 인증은 이 컴퓨터의 Claude Code 로그인 또는 CLAUDE_CODE_OAUTH_TOKEN. */
export class SdkRunner implements AgentRunner {
  async *run(opts: RunOptions): AsyncIterable<AgentEvent> {
    const allowed = new Set(opts.allowedTools);
    const stream = query({
      prompt: opts.prompt,
      options: {
        model: opts.model,
        systemPrompt: opts.systemPrompt,
        resume: opts.resume,
        cwd: opts.cwd,
        includePartialMessages: true,
        // 봇이 볼 수 있는 도구 자체를 허용 목록으로 좁힌다. 읽기 도구처럼 권한 확인 없이 열리는 도구도 막는다.
        tools: [...allowed],
        maxTurns: opts.maxTurns ?? DEFAULT_MAX_TURNS,
        persistSession: opts.persistSession,
        // 이 컴퓨터의 사용자·프로젝트 설정(권한, 훅, CLAUDE.md)을 읽지 않는다.
        settingSources: [],
        // allowedTools에 넣으면 SDK가 canUseTool을 건너뛰므로, 허용·거절을 모두 이 함수에서 정한다.
        canUseTool: async (toolName) =>
          allowed.has(toolName)
            ? { behavior: 'allow' }
            : { behavior: 'deny', message: `이 봇은 ${toolName} 도구를 쓸 수 없어요.` },
      },
    });
    let streamedText = '';
    for await (const m of stream) {
      if (m.type === 'stream_event' && m.parent_tool_use_id === null) {
        const e = m.event;
        if (e.type === 'content_block_delta' && e.delta.type === 'text_delta') {
          streamedText += e.delta.text;
          yield { type: 'text', text: e.delta.text };
        }
      } else if (m.type === 'assistant' && m.parent_tool_use_id === null) {
        for (const block of m.message.content) {
          if (block.type === 'tool_use') yield { type: 'tool', name: block.name };
        }
      } else if (m.type === 'result') {
        if (m.subtype === 'success' && m.is_error) {
          // 사용량 한도, API 오류처럼 "성공" 모양으로 온 실패는 답으로 기록하지 않는다.
          yield { type: 'error', message: m.result || '봇 실행이 실패했어요.' };
        } else if (m.subtype === 'success') {
          yield {
            type: 'done',
            sessionId: m.session_id,
            text: m.result || streamedText,
            model: Object.keys(m.modelUsage ?? {})[0] ?? opts.model,
            costUsd: m.total_cost_usd ?? 0,
            usage: {
              inputTokens: m.usage?.input_tokens ?? 0,
              outputTokens: m.usage?.output_tokens ?? 0,
              cacheReadTokens: m.usage?.cache_read_input_tokens ?? 0,
            },
          };
        } else {
          yield { type: 'error', message: `봇 실행이 끝나지 못했어요(${m.subtype}).` };
        }
      }
    }
  }
}
