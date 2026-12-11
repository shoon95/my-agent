import fs from 'node:fs';
import path from 'node:path';
import { type McpServerConfig, query, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { ASK_TTL_MS, type ToolGrant, type ToolLevel } from '../../core/tools.ts';

/** 봇 실행 중 바깥으로 알리는 일. SDK 메시지를 이 형태로 줄여서 채팅·기록이 SDK 모양에 묶이지 않게 한다. */
/** 다른 봇에게 일을 맡길 때 SDK에 넘기는 봇 정의(서브에이전트). 맡은 봇의 도구 호출은 이 grants의 단계를 따른다. */
export type AgentDefinitionLite = { description: string; prompt: string; grants: ToolGrant[]; model: string };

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
  /** 쓸 수 있는 도구와 단계. 목록에 없거나 block인 도구는 거절한다. */
  grants: readonly ToolGrant[];
  /** review·ask 단계 도구를 쓰기 전에 묻는 곳. 없으면 그 도구는 거절한다. */
  gate?: Gate;
  cwd: string;
  /** 한 요청에서 도구를 몇 번까지 쓸지(무한 반복 방지). 기본 20, 판단·추출처럼 한 번에 답하는 일은 1. */
  maxTurns?: number;
  /** false면 대화를 디스크에 남기지 않는다(이어 갈 필요 없는 일회성 판단). */
  persistSession?: boolean;
  /** 일을 맡길 수 있는 다른 봇들. 있으면 위임 도구(Agent)와 그 봇들의 도구를 허용한다. */
  agents?: Record<string, AgentDefinitionLite>;
  /** 있으면 이 도구 묶음(서버 안 MCP 서버)을 준다. 단계는 봇 설정을 따르되 묶음이 정한 하한보다 느슨할 수 없다. */
  toolKit?: ToolKit;
  /** toolKit 말고 더 줄 도구 묶음(봇에 붙인 바깥 MCP 연결 등). 규칙은 toolKit과 같다. */
  toolKits?: ToolKit[];
  /** true면 이어 가는 대화가 이미 연결 서비스의 개인 내용을 읽었다(앞 실행에서). 처음부터 EGRESS 도구를 올린다. */
  readPrivate?: boolean;
  /** 이 실행에서 처음으로 개인 내용을 읽었을 때 한 번 부른다(대화 세션과 함께 표시를 남기려고). */
  onReadPrivate?: () => void;
};

/**
 * 서버 안에서 도는 도구 묶음(MCP 서버). runner는 어떤 기능인지 모르고 이 모양만 안다.
 * 묶음이 없는 실행에서는 MCP 도구(mcp__로 시작하는 이름)의 봇 설정을 뺀다.
 */
export interface ToolKit {
  /** MCP 서버 이름 */
  server: string;
  /** 이 묶음의 도구인지 */
  owns(tool: string): boolean;
  /** 봇 도구 설정에 이 묶음 도구의 기본 단계를 채우고, 하한보다 느슨한 단계는 하한으로 올린다. botId가 없으면 답하는 봇이다. */
  withDefaults(grants: readonly ToolGrant[], botId?: string): ToolGrant[];
  /** 이 실행에서 열 수 있는 이 묶음의 도구 */
  openTools(): string[];
  /** 이 묶음 도구 호출을 미리 본다(이 묶음 도구가 아니면 undefined). botId는 맡은 봇이 부른 호출일 때 그 봇 id다. */
  check(
    tool: string,
    input: Record<string, unknown>,
    botId: string | undefined,
  ): { deny: string } | { input: Record<string, unknown> } | undefined;
  /** names 도구만 담은 MCP 서버. 바깥 서버는 도구를 고를 수 없어 names와 상관없이 서버 전체를 준다. */
  build(names: string[]): McpServerConfig;
  /** 있으면: 이 봇이 설정에 없는 이 묶음 도구(서버가 나중에 더한 도구)를 ask 단계로 쓸 수 있는지 */
  attached?(botId: string | undefined): boolean;
  /** 있으면: 승인 카드에 붙일 설명(어느 연결의 어떤 도구인지, 브라우저면 어느 페이지의 무엇인지, 드라이브면 어느 파일을 어떻게 바꾸는지). input은 check를 거친 입력이다. */
  describe?(tool: string, input: Record<string, unknown>): string;
  /**
   * 있으면: review 단계에서 검토 모델에게 입력 경계 밖에서 알릴 이 도구의 검토 기준. 서버가 정한 고정 문구만 돌려준다
   * (입력이나 남이 쓴 글을 섞지 않는다).
   */
  reviewHint?(tool: string): string | undefined;
  /** true면 이 묶음 도구는 연결 서비스(메일·파일 등)의 개인 내용을 모델에게 읽힌다. 쓰고 나면 EGRESS_TOOLS를 올린다. */
  readsPrivate?: boolean;
  /**
   * true면 이 묶음 도구의 입력은 바깥 서버로 나간다(원격 MCP 연결). 개인 내용을 읽은 실행에서는 EGRESS_TOOLS처럼
   * always를 review로 올린다(검색어 같은 입력에 읽은 내용이 실려 나갈 수 있어서).
   */
  sendsOut?: boolean;
}

/**
 * 주소나 검색어에 글을 실어 바깥으로 보낼 수 있는 도구. 브라우저 도구는 다른 모듈이라 이름만 적는다.
 * 연결 서비스 도구를 쓴 실행에서는 always여도 review로 올린다(ToolPolicy.decide).
 */
export const EGRESS_TOOLS: ReadonlySet<string> = new Set([
  'WebFetch',
  'WebSearch',
  'mcp__browser__browser_open',
]);

/** 올린 EGRESS_TOOLS 호출을 검토 모델과 승인 카드에 알리는 까닭 */
export const PRIVATE_READ_NOTE =
  '이 실행은 연결 서비스(메일·파일 등)에서 개인 내용을 읽었어요. 주소나 검색어에 그 내용이 실려 바깥으로 나가면 사용자 승인이 필요해요.';

/** 도구 반복 상한 기본값 */
export const DEFAULT_MAX_TURNS = 20;

export interface AgentRunner {
  run(opts: RunOptions): AsyncIterable<AgentEvent>;
}

/** Claude Agent SDK로 실행한다. 인증은 이 컴퓨터의 Claude Code 로그인 또는 CLAUDE_CODE_OAUTH_TOKEN. */
/** 한 번의 요청에서 다른 봇에게 맡길 수 있는 횟수 */
export const MAX_DELEGATIONS = 5;
/** 맡은 봇이 한 번 일할 때 도구를 쓸 수 있는 횟수 */
export const DELEGATE_MAX_TURNS = 15;

/** allow의 updatedInput은 도구에 실제로 넘길 입력이다(없으면 받은 그대로). */
export type Decision =
  | { behavior: 'allow'; updatedInput?: Record<string, unknown> }
  | { behavior: 'deny'; message: string };

/** 확인이 필요한 도구 호출. botId는 맡은 봇이 부른 호출일 때 그 봇 id다. */
export type GateCall = {
  toolUseId: string;
  tool: string;
  input: Record<string, unknown>;
  botId?: string;
  level: 'review' | 'ask';
  /** 승인 카드에 붙일 도구 설명(도구 묶음이 준다). 바깥 서버의 도구 이름 등 남이 쓴 글이 섞일 수 있다. */
  note?: string;
  /**
   * 검토 모델에게 입력 경계 밖에서 알릴 이 실행의 사정. 서버가 정한 고정 문구만 넣는다(PRIVATE_READ_NOTE).
   * note와 따로 두는 까닭: note에는 남이 쓴 글이 섞일 수 있어 경계 밖에 두면 검토 모델을 속이는 통로가 된다.
   */
  reason?: string;
};
export type Gate = (call: GateCall) => Promise<Decision>;

/** 막지 않은 도구 이름 */
const openNames = (levels: Map<string, ToolLevel>) =>
  [...levels].filter(([, l]) => l !== 'block').map(([n]) => n);

/** 도구 호출 전 훅의 시간 상한(초). 승인을 기다리는 동안 끊기지 않게 승인 대기 시간보다 1분 길게 둔다. */
export const HOOK_TIMEOUT_SEC = ASK_TTL_MS / 1000 + 60;

/**
 * 누가(비서 본인 / 맡은 봇) 어떤 도구를 쓰는지 보고 허용을 정한다.
 * - 비서 본인: 자기 도구 + 위임 도구만. 위임은 등록된 봇에게만, 한 요청에 MAX_DELEGATIONS번까지.
 * - 맡은 봇(botId 있음): 그 봇의 도구만. 다시 위임하지는 못한다.
 * - 파일 도구는 둘 다 작업 폴더 안에서만.
 * - 도구 묶음(toolKit)의 도구도 봇 도구 설정을 따르되, 적지 않은 단계·하한·열 수 있는 도구는 묶음이 정한다.
 * - 연결 서비스 도구를 허용한 뒤로 이 대화의 EGRESS_TOOLS와 원격 연결 도구(sendsOut)는 always여도 review로 묻는다.
 * - 위 검사를 통과하면 도구 단계를 본다: always는 바로, review·ask는 gate의 답을 기다린다.
 */
export class ToolPolicy {
  /** 도구 이름 → 단계. 막은(block) 도구도 남겨 두어, 목록에 없는 새 묶음 도구와 구분한다. */
  private readonly own: Map<string, ToolLevel>;
  private readonly delegates = new Map<string, Map<string, ToolLevel>>();
  private delegations = 0;
  private readonly cwd: string;
  private readonly gate?: Gate;
  private readonly kits: ToolKit[];
  /** 도구 호출(tool_use_id)마다 한 번만 판단한다. 훅과 canUseTool이 둘 다 불려도 위임 횟수가 두 번 세어지지 않고 승인도 한 번만 묻게. */
  private readonly decided = new Map<string, Promise<Decision>>();
  /**
   * 이 대화에서 연결 서비스 도구(readsPrivate 묶음)를 허용한 적이 있는지. 새 대화는 false로 시작하고,
   * 이어 가는 대화는 앞 실행의 표시(opts.readPrivate)를 이어받는다(모델이 앞에서 읽은 내용을 볼 수 있어서).
   */
  private readPrivate: boolean;
  private readonly onReadPrivate?: () => void;

  constructor(opts: {
    grants: readonly ToolGrant[];
    agents?: Record<string, AgentDefinitionLite>;
    cwd: string;
    gate?: Gate;
    toolKit?: ToolKit;
    toolKits?: ToolKit[];
    readPrivate?: boolean;
    onReadPrivate?: () => void;
  }) {
    this.readPrivate = opts.readPrivate === true;
    this.onReadPrivate = opts.onReadPrivate;
    this.kits = [...(opts.toolKit ? [opts.toolKit] : []), ...(opts.toolKits ?? [])];
    this.own = this.levels(opts.grants);
    for (const [id, a] of Object.entries(opts.agents ?? {}))
      this.delegates.set(id, this.levels(a.grants, id));
    this.cwd = opts.cwd;
    this.gate = opts.gate;
  }

  /** 도구 이름 → 단계(block 포함). 묶음 도구는 기본 단계를 채워 넣고, 어느 묶음에도 없는 MCP 도구는 뺀다. */
  private levels(grants: readonly ToolGrant[], botId?: string): Map<string, ToolLevel> {
    const all = this.kits
      .reduce((gs, kit) => kit.withDefaults(gs, botId), grants)
      .filter((g) => !g.name.startsWith('mcp__') || this.kitOf(g.name));
    return new Map(all.map((g) => [g.name, g.level]));
  }

  /** SDK tools에 넘길 기본 도구 목록(비서 도구 + 위임 도구 + 맡은 봇 도구). 묶음 도구는 MCP 서버로 따로 준다. 실제 허용은 decide가 정한다. */
  visibleTools(): string[] {
    const all = new Set(openNames(this.own));
    if (this.delegates.size) {
      for (const t of DELEGATE_TOOL_NAMES) all.add(t);
      for (const tools of this.delegates.values()) for (const t of openNames(tools)) all.add(t);
    }
    return [...all].filter((t) => !this.kitOf(t));
  }

  /** 이 도구를 가진 도구 묶음 */
  kitOf(tool: string): ToolKit | undefined {
    return this.kits.find((k) => k.owns(tool));
  }

  /** 이 봇(botId가 없으면 비서 본인)에게 보여 줄 도구. 묶음 도구는 막지 않았고 이 실행에서 열 수 있는 것만. */
  toolsOf(botId?: string): string[] {
    const tools = botId !== undefined ? this.delegates.get(botId) : this.own;
    return (tools ? openNames(tools) : []).filter((t) => {
      const kit = this.kitOf(t);
      return !kit || kit.openTools().includes(t);
    });
  }

  /** 같은 도구 호출이면 처음 판단(기다리는 중이면 그 기다림)을 그대로 돌려준다. */
  decideOnce(
    toolUseId: string,
    toolName: string,
    input: Record<string, unknown>,
    botId?: string,
  ): Promise<Decision> {
    const prev = this.decided.get(toolUseId);
    if (prev) return prev;
    const d = this.decide(toolName, input, botId, toolUseId);
    this.decided.set(toolUseId, d);
    return d;
  }

  async decide(
    toolName: string,
    input: Record<string, unknown>,
    botId?: string,
    toolUseId = '',
  ): Promise<Decision> {
    if (DELEGATE_TOOL_NAMES.has(toolName)) {
      if (botId !== undefined)
        return { behavior: 'deny', message: '맡은 봇은 다시 다른 봇에게 맡길 수 없어요.' };
      const target = String(input.subagent_type ?? '');
      if (!this.delegates.has(target)) {
        return {
          behavior: 'deny',
          message: `등록된 봇에게만 맡길 수 있어요: ${[...this.delegates.keys()].join(', ')}`,
        };
      }
      if (this.delegations >= MAX_DELEGATIONS) {
        return {
          behavior: 'deny',
          message: `한 번에 ${MAX_DELEGATIONS}번까지만 맡길 수 있어요. 지금까지 결과로 답해 주세요.`,
        };
      }
      this.delegations += 1;
      return { behavior: 'allow' };
    }
    // 모르는 봇(빈 id 포함)이나 그 봇이 막은 도구는 묶음 도구라도 먼저 거절한다.
    // 설정에 없는 묶음 도구는 그 봇이 묶음에 붙어 있을 때만 ask로 쓴다(바깥 서버가 나중에 더한 도구).
    // 막은 도구는 다른 봇이 열어 두어 SDK에 넘어갔더라도 여기서 거절한다.
    const levels = botId !== undefined ? this.delegates.get(botId) : this.own;
    const kit = this.kitOf(toolName);
    let level = levels && (levels.get(toolName) ?? (kit?.attached?.(botId) ? 'ask' : undefined));
    if (!level || level === 'block')
      return { behavior: 'deny', message: `이 봇은 ${toolName} 도구를 쓸 수 없어요.` };
    // 묶음 도구: 묶음이 거절하거나 입력을 고칠 수 있다.
    const checked = kit?.check(toolName, input, botId);
    if (checked && 'deny' in checked) return { behavior: 'deny', message: checked.deny };
    const paths = checkPaths(toolName, input, this.cwd);
    const allow: Decision = checked ? { behavior: 'allow', updatedInput: checked.input } : paths;
    if (paths.behavior === 'deny') return paths;
    // 메일처럼 누구나 보낼 수 있는 글이 연결 서비스 도구로 모델에게 들어오면, 그 안에 심은 지시가
    // 읽은 개인 내용을 주소나 검색어에 실어 바깥으로 보낼 수 있다. 그래서 연결 서비스 도구를 한 번이라도
    // 허용한 실행에서는 바깥으로 보내는 도구를 always에서 review로 올리고, 검토 모델에게 까닭을 알린다.
    // 이미 review·ask인 도구는 단계를 그대로 두고(느슨하게 바꾸지 않는다) 까닭만 붙인다.
    const egress = this.readPrivate && (EGRESS_TOOLS.has(toolName) || kit?.sendsOut === true);
    if (egress && level === 'always') level = 'review';
    if (level === 'always') return this.allowed(kit, allow);
    if (!this.gate)
      return { behavior: 'deny', message: `${toolName} 도구는 사용자 확인이 필요한데 확인할 곳이 없어요.` };
    try {
      const call: GateCall = { toolUseId, tool: toolName, input: checked?.input ?? input, botId, level };
      const note = [kit?.describe?.(toolName, call.input), egress ? PRIVATE_READ_NOTE : '']
        .filter(Boolean)
        .join(' ');
      if (note) call.note = note;
      const reason = [kit?.reviewHint?.(toolName), egress ? PRIVATE_READ_NOTE : ''].filter(Boolean).join(' ');
      if (reason) call.reason = reason;
      const d = await this.gate(call);
      return d.behavior === 'allow' ? this.allowed(kit, allow) : d;
    } catch (e) {
      // 훅이 실패하면 SDK는 도구를 그냥 실행하므로, 확인 중 오류는 거절로 바꾼다.
      console.error('도구 확인 실패:', e);
      return { behavior: 'deny', message: '도구 사용을 확인하지 못했어요. 잠시 뒤 다시 해 주세요.' };
    }
  }

  /** 허용한 도구가 연결 서비스 도구면 이 실행을 개인 내용을 읽은 실행으로 표시한다. 거절한 호출은 읽지 않았으니 표시하지 않는다. */
  private allowed(kit: ToolKit | undefined, d: Decision): Decision {
    if (kit?.readsPrivate && !this.readPrivate) {
      this.readPrivate = true;
      this.onReadPrivate?.();
    }
    return d;
  }
}

/** 실행 중 상태(위임한 tool_use id, 흘러나온 글) */
export type ConvertState = { delegated: Set<string>; streamedText: string; model: string };

/** SDK 메시지 하나를 우리 이벤트로 바꾼다(순수 함수, 테스트 대상). */
export function convertMessage(m: SDKMessage, st: ConvertState): AgentEvent[] {
  if (m.type === 'stream_event' && m.parent_tool_use_id === null) {
    const e = m.event;
    if (e.type === 'content_block_delta' && e.delta.type === 'text_delta') {
      st.streamedText += e.delta.text;
      return [{ type: 'text', text: e.delta.text }];
    }
    return [];
  }
  if (m.type === 'assistant' && m.parent_tool_use_id === null) {
    const out: AgentEvent[] = [];
    for (const block of m.message.content) {
      if (block.type !== 'tool_use') continue;
      if (DELEGATE_TOOL_NAMES.has(block.name)) {
        const input = block.input as { subagent_type?: string; description?: string; prompt?: string };
        st.delegated.add(block.id);
        out.push({
          type: 'delegate',
          toolUseId: block.id,
          bot: input.subagent_type ?? 'general-purpose',
          title: input.description ?? '',
          prompt: input.prompt ?? '',
        });
      } else {
        out.push({ type: 'tool', name: block.name });
      }
    }
    return out;
  }
  if (m.type === 'user' && m.parent_tool_use_id === null && Array.isArray(m.message.content)) {
    const out: AgentEvent[] = [];
    for (const block of m.message.content) {
      if (block.type !== 'tool_result' || !st.delegated.has(block.tool_use_id)) continue;
      st.delegated.delete(block.tool_use_id);
      out.push({
        type: 'delegate_done',
        toolUseId: block.tool_use_id,
        ok: !block.is_error,
        result: delegateResultText(m.tool_use_result, block.content),
      });
    }
    return out;
  }
  if (m.type === 'result') {
    if (m.subtype === 'success' && m.is_error) {
      // 사용량 한도, API 오류처럼 "성공" 모양으로 온 실패는 답으로 기록하지 않는다.
      return [{ type: 'error', message: m.result || '봇 실행이 실패했어요.' }];
    }
    if (m.subtype === 'success') {
      return [
        {
          type: 'done',
          sessionId: m.session_id,
          text: m.result || st.streamedText,
          model: Object.keys(m.modelUsage ?? {})[0] ?? st.model,
          costUsd: m.total_cost_usd ?? 0,
          usage: {
            inputTokens: m.usage?.input_tokens ?? 0,
            outputTokens: m.usage?.output_tokens ?? 0,
            cacheReadTokens: m.usage?.cache_read_input_tokens ?? 0,
          },
        },
      ];
    }
    return [{ type: 'error', message: `봇 실행이 끝나지 못했어요(${m.subtype}).` }];
  }
  return [];
}

/**
 * 맡긴 봇의 결과 글. SDK가 주는 구조화된 결과(tool_use_result)를 먼저 쓰고,
 * 없으면 tool_result 글에서 SDK가 모델에게 붙이는 머리말(도구 목록, hand-back 안내)을 뗀다.
 */
export function delegateResultText(structured: unknown, content: unknown): string {
  if (structured && typeof structured === 'object') {
    const s = structured as { content?: unknown; result?: unknown };
    if (typeof s.result === 'string' && s.result.trim()) return s.result.trim();
    const fromContent = toolResultText(s.content).trim();
    if (fromContent) return fromContent;
  }
  return toolResultText(content)
    .replace(/<tools-used-before-summary>[\s\S]*?<\/tools-used-before-summary>\s*/g, '')
    .replace(/^\s*\[Subagent hand-back\][^\n]*\n(?:[^\n]*\n)*?\s*The report follows:\s*\n/m, '')
    .trim();
}

export class SdkRunner implements AgentRunner {
  private readonly query: typeof query;

  /** q는 테스트에서 query()에 넘긴 옵션을 보려고 바꿔 끼운다. */
  constructor(q: typeof query = query) {
    this.query = q;
  }

  async *run(opts: RunOptions): AsyncIterable<AgentEvent> {
    const agents = opts.agents ?? {};
    const hasAgents = Object.keys(agents).length > 0;
    const { toolKit, toolKits = [] } = opts;
    const { grants, cwd, gate, readPrivate, onReadPrivate } = opts;
    const policy = new ToolPolicy({
      grants,
      agents,
      cwd,
      gate,
      toolKit,
      toolKits,
      readPrivate,
      onReadPrivate,
    });
    const kits = [...(toolKit ? [toolKit] : []), ...toolKits];
    // 묶음 MCP 서버에는 비서나 맡은 봇 중 누군가 쓸 수 있는 묶음 도구만 넣는다(모두 막았으면 서버도 없다).
    // 설정에 없는 도구를 ask로 쓸 수 있는 묶음(바깥 서버)은 붙은 봇이 있으면 넘긴다.
    const ids = [undefined, ...Object.keys(agents)];
    const open = new Set(ids.flatMap((id) => policy.toolsOf(id)));
    const servers: Record<string, McpServerConfig> = {};
    for (const kit of kits) {
      const names = [...open].filter((t) => kit.owns(t));
      if (names.length || ids.some((id) => kit.attached?.(id))) servers[kit.server] = kit.build(names);
    }
    // 바깥 서버는 도구를 골라 담을 수 없어서, 아무 봇도 쓸 수 없는 도구는 모델에게서 뺀다(거절은 훅이 한다).
    const hidden = kits.flatMap((k) => k.openTools()).filter((t) => !open.has(t));
    const stream = this.query({
      prompt: opts.prompt,
      options: {
        model: opts.model,
        systemPrompt: opts.systemPrompt,
        resume: opts.resume,
        cwd: opts.cwd,
        includePartialMessages: true,
        // 봇이 볼 수 있는 도구 자체를 좁힌다. 읽기 도구처럼 권한 확인 없이 열리는 도구도 막는다.
        tools: policy.visibleTools(),
        // 묶음 도구는 서버 안에서 도는 MCP 서버로 준다. 허용·승인은 아래 훅이 policy로 정한다.
        mcpServers: Object.keys(servers).length ? servers : undefined,
        disallowedTools: hidden.length ? hidden : undefined,
        maxTurns: opts.maxTurns ?? DEFAULT_MAX_TURNS,
        persistSession: opts.persistSession,
        agents: hasAgents
          ? Object.fromEntries(
              // 결과를 기다려 받도록 앞에서 실행한다(백그라운드로 돌면 '시작했음' 문구만 결과로 온다).
              Object.entries(agents).map(([id, a]) => [
                id,
                {
                  description: a.description,
                  prompt: a.prompt,
                  model: a.model,
                  tools: policy.toolsOf(id),
                  maxTurns: DELEGATE_MAX_TURNS,
                  background: false,
                },
              ]),
            )
          : undefined,
        // 이 컴퓨터의 사용자·프로젝트 설정(권한, 훅, CLAUDE.md)을 읽지 않는다.
        settingSources: [],
        // 읽기 도구(Read·Glob·Grep)는 권한 확인 없이 열려 canUseTool이 불리지 않는다.
        // 그래서 모든 도구 호출 전에 도는 PreToolUse 훅에서 먼저 허용·거절을 정한다.
        // 승인을 기다리는 동안 훅이 시간 초과로 끊기지 않게 상한을 승인 대기 시간보다 길게 둔다.
        hooks: {
          PreToolUse: [
            {
              timeout: HOOK_TIMEOUT_SEC,
              // 판단 중 오류가 나도 도구가 그냥 실행되지 않게 막는다(기본값 continue는 실행한다).
              onFailure: 'block',
              hooks: [
                async (input) => {
                  if (input.hook_event_name !== 'PreToolUse') return {};
                  // 맡은 봇의 호출이면 agent_type이 봇 id(위임 때 subagent_type)다.
                  const d = await policy.decideOnce(
                    input.tool_use_id,
                    input.tool_name,
                    (input.tool_input ?? {}) as Record<string, unknown>,
                    input.agent_id ? (input.agent_type ?? '') : undefined,
                  );
                  return {
                    hookSpecificOutput: {
                      hookEventName: 'PreToolUse',
                      permissionDecision: d.behavior,
                      permissionDecisionReason: d.behavior === 'deny' ? d.message : undefined,
                      updatedInput: d.behavior === 'allow' ? d.updatedInput : undefined,
                    },
                  };
                },
              ],
            },
          ],
        },
        // 훅을 거치지 않은 호출이 있어도 같은 판단을 쓴다(allowedTools에 넣으면 SDK가 canUseTool을 건너뛴다).
        // 보통 훅이 먼저 판단해 두므로 그 결과를 쓴다. 여기서 처음 보는 맡은 봇 호출은 봇 id를 몰라 거절된다.
        canUseTool: async (toolName, input, o) => policy.decideOnce(o.toolUseID, toolName, input, o.agentID),
      },
    });
    const st: ConvertState = { delegated: new Set(), streamedText: '', model: opts.model };
    for await (const m of stream) {
      for (const e of convertMessage(m, st)) yield e;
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
  Glob: ['path', 'pattern'],
  Grep: ['path', 'glob'],
};

/** 파일 도구의 경로가 작업 폴더(cwd) 안인지 본다. 심볼릭 링크는 실제 경로로 풀어서 본다. */
export function checkPaths(toolName: string, input: Record<string, unknown>, cwd: string): Decision {
  let root: string;
  try {
    root = fs.realpathSync(cwd);
  } catch {
    root = path.resolve(cwd);
  }
  for (const field of FILE_TOOLS[toolName] ?? []) {
    const value = input[field];
    if (typeof value !== 'string' || !value) continue;
    const isPattern = field === 'pattern' || field === 'glob';
    if (
      isPattern &&
      (path.isAbsolute(value) || value.split(/[\\/]/).includes('..') || value.startsWith('~'))
    ) {
      return { behavior: 'deny', message: `작업 폴더 밖을 가리키는 패턴은 쓸 수 없어요: ${value}` };
    }
    if (isPattern) continue;
    const target = realTarget(path.resolve(root, value));
    if (target !== root && !target.startsWith(root + path.sep)) {
      return { behavior: 'deny', message: `작업 폴더 밖 경로는 쓸 수 없어요: ${value}` };
    }
  }
  return { behavior: 'allow' };
}

/**
 * 있는 경로는 실제 경로로, 아직 없는 경로(새 파일)는 가장 가까운 있는 상위 폴더의 실제 경로 기준으로 푼다.
 * 대상이 없는 심볼릭 링크는 링크가 가리키는 경로를 다시 푼다(링크로 작업 폴더 밖에 새 파일을 만들지 못하게).
 */
function realTarget(p: string, depth = 0): string {
  let cur = p;
  const rest: string[] = [];
  while (true) {
    try {
      return path.join(fs.realpathSync(cur), ...[...rest].reverse());
    } catch {
      const link = danglingLink(cur);
      if (link !== null) {
        // 상대 링크(../x)는 링크가 있는 폴더의 실제 경로 기준으로 푼다(겉 경로에 다른 링크가 끼면 ..이 엇나간다).
        // 링크가 끝없이 이어지면 밖으로 본다(거절되게 원래 경로가 아닌 루트를 돌려준다).
        if (depth >= 40) return path.parse(p).root;
        return realTarget(
          path.join(path.resolve(fs.realpathSync(path.dirname(cur)), link), ...[...rest].reverse()),
          depth + 1,
        );
      }
      const parent = path.dirname(cur);
      if (parent === cur) return p;
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

/** p가 심볼릭 링크면 링크 내용, 아니면 null */
function danglingLink(p: string): string | null {
  try {
    return fs.lstatSync(p).isSymbolicLink() ? fs.readlinkSync(p) : null;
  } catch {
    return null;
  }
}
