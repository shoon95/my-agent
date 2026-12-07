import path from 'node:path';
import { query } from '@anthropic-ai/claude-agent-sdk';

/** 봇 실행 중 바깥으로 알리는 일. SDK 메시지를 이 형태로 줄여서 채팅·기록이 SDK 모양에 묶이지 않게 한다. */
/** 다른 봇에게 일을 맡길 때 SDK에 넘기는 봇 정의(서브에이전트) */
export type AgentDefinitionLite = { description: string; prompt: string; tools: string[]; model: string };

const DELEGATE_TOOL_NAMES = new Set(['Agent', 'Task']);

export type AgentEvent =
  | { type: 'text'; text: string }
  | { type: 'tool'; name: string }
  /** 다른 봇에게 일을 맡기기 시작했다 */
  | { type: 'delegate'; toolUseId: string; bot: string; title: string; prompt: string }
  /** 맡긴 일이 끝났다 */
  | { type: 'delegate_done'; toolUseId: string; ok: boolean; result: string }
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
  /** 도구를 몇 번까지 쓰게 할지. 판단·추출처럼 한 번에 답하는 일은 1. */
  maxTurns?: number;
  /** false면 대화를 디스크에 남기지 않는다(이어 갈 필요 없는 일회성 판단). */
  persistSession?: boolean;
  /** 일을 맡길 수 있는 다른 봇들. 있으면 위임 도구(Agent)와 그 봇들의 도구를 허용한다. */
  agents?: Record<string, AgentDefinitionLite>;
  /** Claude Code 실행 환경변수. 주면 process.env 대신 이것만 넘긴다(인증 정보를 고를 때). */
  env?: Record<string, string | undefined>;
};

export interface AgentRunner {
  run(opts: RunOptions): AsyncIterable<AgentEvent>;
}

/** Claude Agent SDK로 실행한다. 인증은 이 컴퓨터의 Claude Code 로그인 또는 CLAUDE_CODE_OAUTH_TOKEN. */
export class SdkRunner implements AgentRunner {
  async *run(opts: RunOptions): AsyncIterable<AgentEvent> {
    const allowed = new Set(opts.allowedTools);
    const agents = opts.agents ?? {};
    if (Object.keys(agents).length) {
      for (const t of DELEGATE_TOOL_NAMES) allowed.add(t);
      // 맡은 봇의 도구 호출도 같은 권한 확인을 거친다. 봇마다 쓸 도구는 정의의 tools로 묶여 있다.
      for (const a of Object.values(agents)) for (const t of a.tools) allowed.add(t);
    }
    const delegated = new Set<string>();
    const stream = query({
      prompt: opts.prompt,
      options: {
        model: opts.model,
        systemPrompt: opts.systemPrompt,
        resume: opts.resume,
        cwd: opts.cwd,
        includePartialMessages: true,
        maxTurns: opts.maxTurns,
        persistSession: opts.persistSession,
        agents: Object.keys(agents).length ? agents : undefined,
        env: opts.env,
        // 이 컴퓨터의 사용자·프로젝트 설정(권한, 훅, CLAUDE.md)을 읽지 않는다.
        settingSources: [],
        // allowedTools에 넣으면 SDK가 canUseTool을 건너뛰므로, 허용·거절을 모두 이 함수에서 정한다.
        canUseTool: async (toolName, input) => decideTool(toolName, input, allowed, opts.cwd),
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
          if (block.type !== 'tool_use') continue;
          if (DELEGATE_TOOL_NAMES.has(block.name)) {
            const input = block.input as { subagent_type?: string; description?: string; prompt?: string };
            delegated.add(block.id);
            yield {
              type: 'delegate',
              toolUseId: block.id,
              bot: input.subagent_type ?? 'general-purpose',
              title: input.description ?? '',
              prompt: input.prompt ?? '',
            };
          } else {
            yield { type: 'tool', name: block.name };
          }
        }
      } else if (m.type === 'user' && m.parent_tool_use_id === null && Array.isArray(m.message.content)) {
        for (const block of m.message.content) {
          if (block.type !== 'tool_result' || !delegated.has(block.tool_use_id)) continue;
          delegated.delete(block.tool_use_id);
          yield {
            type: 'delegate_done',
            toolUseId: block.tool_use_id,
            ok: !block.is_error,
            result: toolResultText(block.content),
          };
        }
      } else if (m.type === 'result') {
        if (m.subtype === 'success') {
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

function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((c) => (c && typeof c === 'object' && 'text' in c ? String((c as { text: unknown }).text) : ''))
      .join('\n');
  }
  return '';
}

/** 파일을 다루는 도구와 경로가 들어 있는 입력 칸 */
const FILE_TOOLS: Record<string, string[]> = {
  Read: ['file_path'],
  Write: ['file_path'],
  Edit: ['file_path'],
  Glob: ['path'],
  Grep: ['path'],
};

/** 허용 목록에 있는 도구만, 파일 도구는 작업 폴더(cwd) 안의 경로만 허용한다. */
export function decideTool(
  toolName: string,
  input: Record<string, unknown>,
  allowed: Set<string>,
  cwd: string,
): { behavior: 'allow' } | { behavior: 'deny'; message: string } {
  if (!allowed.has(toolName))
    return { behavior: 'deny', message: `이 봇은 ${toolName} 도구를 쓸 수 없어요.` };
  for (const field of FILE_TOOLS[toolName] ?? []) {
    const value = input[field];
    if (typeof value !== 'string' || !value) continue;
    const target = path.resolve(cwd, value);
    const root = path.resolve(cwd);
    if (target !== root && !target.startsWith(root + path.sep)) {
      return { behavior: 'deny', message: `작업 폴더 밖 경로는 쓸 수 없어요: ${value}` };
    }
  }
  return { behavior: 'allow' };
}
