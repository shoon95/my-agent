import { createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk';
import type { ToolKit } from '../../adapters/claude/runner.ts';
import type { GoogleDeps } from '../../adapters/google/api.ts';
import type { McpTool } from '../../adapters/mcp/client.ts';
import { belowFloor, type ToolGrant, type ToolRule } from '../bots/permissions.ts';
import {
  DRIVE_WRITE_TOOLS,
  driveApprovalNote,
  driveNameMissing,
  driveTools,
  driveWriteDenied,
} from './drive.ts';
import { gmailTools } from './gmail.ts';
import { calendarTools } from './google.ts';

/** SDK에 넘기는 MCP 서버 이름. 사용자가 정한 연결 이름 대신 id로 만들어 도구 이름이 mcp__c<id>__<도구>가 된다. */
export const serverName = (id: number) => `c${id}`;

/** SDK가 MCP 도구 이름을 만드는 방식(영문·숫자·_·- 말고는 _로 바꾼다)과 같게 만든다. */
export const toolName = (id: number, tool: string) =>
  `mcp__${serverName(id)}__${tool.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

/** mcp__c<id>__<도구>의 연결 id. 연결 도구 이름이 아니면 undefined. */
export function connectionIdOf(name: string): number | undefined {
  const m = /^mcp__c([1-9]\d{0,9})__[a-zA-Z0-9_-]+$/.exec(name);
  return m ? Number(m[1]) : undefined;
}

/**
 * 연결 도구의 기본 단계와 하한. 힌트는 바깥 서버가 밝힌 값이라 느슨하게 믿지 않는다.
 * - 읽기 전용(readOnlyHint=true)이면 기본 review, 하한 always. 사용자가 바로 쓰게 풀 수 있다.
 * - 지울 수 있다고 밝힌 도구(destructiveHint=true)는 기본·하한 모두 ask.
 * - 나머지(힌트 없음, 지우지 않는 쓰기)는 기본 ask, 하한 review. MCP 규격은 힌트가 없으면 지울 수 있는 도구로
 *   보라고 하므로 always로는 풀지 못하게 하고, review면 가벼운 모델이 보고 위험하면 ask로 올린다.
 */
export function toolRule(t: McpTool): ToolRule {
  if (t.destructiveHint === true) return { default: 'ask', floor: 'ask' };
  if (t.readOnlyHint === true) return { default: 'review', floor: 'always' };
  return { default: 'ask', floor: 'review' };
}

/** 실행에 넘길 연결 하나. headers에는 실행 직전에 푼 토큰이 들어 있다. */
export type RunConnection = {
  id: number;
  name: string;
  url: string;
  headers: Record<string, string>;
  tools: McpTool[];
  /** 이 연결을 고른 봇 id */
  bots: string[];
  /** Google 연결이면 캘린더·Gmail·드라이브 도구가 호출마다 쓸 토큰·fetch. 이때 url·headers는 쓰지 않는다. */
  google?: GoogleDeps;
};

/**
 * 연결 하나를 runner 도구 묶음으로. 연결을 고른 봇만 쓴다.
 * botId가 없으면 답하는 봇(mainBotId)이다. timeZone은 Google 캘린더 일정에 붙이는 회원 시간대다.
 */
export function connectionKit(c: RunConnection, mainBotId: string, timeZone = 'UTC'): ToolKit {
  const prefix = `mcp__${serverName(c.id)}__`;
  const known = new Map(c.tools.map((t) => [toolName(c.id, t.name), t]));
  const attached = (botId: string | undefined) => c.bots.includes(botId ?? mainBotId);
  const owns = (tool: string) => tool.startsWith(prefix);
  return {
    server: serverName(c.id),
    owns,
    attached,
    // 연결 도구(바깥 MCP 연결, Google 캘린더·Gmail 등)는 개인 내용을 읽힌다. 쓴 뒤 바깥으로 보내는 도구는 runner가 올린다.
    readsPrivate: true,
    // 원격 MCP 연결은 도구 입력이 바깥 서버로 나간다. Google 도구는 Google API로만 가고 보내기·쓰기는 ask 하한이다.
    sendsOut: !c.google,
    withDefaults(grants: readonly ToolGrant[], botId?: string): ToolGrant[] {
      if (!attached(botId)) return grants.filter((g) => !owns(g.name));
      // 적은 단계는 지금 목록의 하한으로 올리고(다시 받은 뒤 힌트가 바뀌었을 수 있다), 적지 않은 도구는 기본 단계로 연다.
      // 목록에서 빠진 이 연결 도구는 새 도구처럼 ask 하한을 둔다(예전에 푼 always가 승인 없이 남지 않게).
      const out = grants.map((g) => {
        const t = known.get(g.name);
        const floor = t ? toolRule(t).floor : owns(g.name) ? 'ask' : undefined;
        return floor && belowFloor(g.name, g.level, floor) ? { name: g.name, level: floor } : g;
      });
      for (const [name, t] of known)
        if (!grants.some((g) => g.name === name)) out.push({ name, level: toolRule(t).default });
      return out;
    },
    openTools: () => [...known.keys()],
    // 드라이브 바꾸기·지우기는 범위가 없으면 승인 카드를 띄우기 전에 막는다(승인해도 실행되지 않으니까).
    // 파일 이름이 없는 요청도 막는다(카드에 id만 보이면 어느 파일인지 알 수 없다).
    check: (tool, input) => {
      const denied =
        c.google &&
        DRIVE_WRITE_TOOLS.includes(tool.slice(prefix.length)) &&
        (driveWriteDenied(c.google.scopes) ?? driveNameMissing(input));
      return denied ? { deny: denied } : undefined;
    },
    build: (names) =>
      c.google
        ? googleServer(serverName(c.id), c.google, timeZone, (t) => names.includes(toolName(c.id, t)))
        : { type: 'http', url: c.url, headers: c.headers },
    describe(tool, input) {
      const t = known.get(tool);
      const what = t && c.google ? driveApprovalNote(t.name, input) : undefined;
      return t
        ? `연결 '${c.name}'의 ${t.name} 도구예요.${what ? ` ${what}` : ''}`
        : `연결 '${c.name}'에 새로 생긴 ${tool.slice(prefix.length)} 도구예요(받아 둔 목록에 없어요).`;
    },
  };
}

/** Google 연결의 캘린더·Gmail·드라이브 MCP 서버. name은 연결의 서버 이름(c<id>), keep은 봇 설정에서 막지 않은 도구만 남긴다. */
function googleServer(name: string, deps: GoogleDeps, tz: string, keep: (t: string) => boolean) {
  const tools = [...calendarTools(deps, tz), ...gmailTools(deps), ...driveTools(deps)];
  return createSdkMcpServer({ name, tools: tools.filter((t) => keep(t.name)) });
}

/** 인증 헤더 값. Authorization에 공백 없는 토큰이면 Bearer를 붙인다("Basic xxx"처럼 형식을 적었으면 그대로). */
export function headerValue(header: string, token: string): string {
  return header.toLowerCase() === 'authorization' && !/\s/.test(token) ? `Bearer ${token}` : token;
}
