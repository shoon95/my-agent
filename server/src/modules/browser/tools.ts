import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { ToolKit } from '../../adapters/claude/runner.ts';
import { AppError } from '../../core/errors.ts';
import {
  BROWSER_SERVER,
  BROWSER_TOOLS,
  belowFloor,
  TOOL_RULES,
  type ToolGrant,
} from '../bots/permissions.ts';
import {
  type BrowserManager,
  type BrowserProfile,
  PASSWORD_DENY,
  targetText,
  UNCHECKED_DENY,
} from './manager.ts';
import { checkUrlShape } from './proxy.ts';

const NAMES: readonly string[] = Object.values(BROWSER_TOOLS);

/** 한 실행에서 브라우저 도구가 쓰는 것. 브라우저는 부른 봇(맡은 봇이면 그 봇)의 프로필로 연다. */
export type BrowserToolContext = { manager: BrowserManager; userId: number; botId: string };

/**
 * 브라우저 도구 호출을 미리 본다(브라우저 도구가 아니면 undefined).
 * - 모든 호출에 부른 봇 id(bot)를 채운다. 도구는 이 값으로 프로필을 고른다(모델이 넣은 값은 덮어쓴다).
 * - 누르기·입력은 마지막 읽기의 ref여야 하고, 승인 카드·검토 모델이 보도록 지금 주소(page)와 요소(target)를 붙인다.
 * - 비밀번호 칸 입력은 단계와 상관없이 거절한다(로그인은 서버가 따로 넣는다). 비밀번호 칸인지 확인하지 못한 칸도 거절한다.
 * - 열기는 주소 모양(아이디·비밀번호가 든 주소 등)을 검토·승인 카드보다 먼저 거절한다. 거절 글에 주소를 넣지 않는다.
 * 이 검사는 검토 모델·승인 카드보다 먼저 돈다(runner).
 */
export function checkBrowserCall(
  ctx: BrowserToolContext,
  tool: string,
  input: Record<string, unknown>,
  caller: string,
): { deny: string } | { input: Record<string, unknown> } | undefined {
  if (!NAMES.includes(tool)) return undefined;
  const base = { ...input, bot: caller };
  if (tool === BROWSER_TOOLS.open) {
    try {
      checkUrlShape(input.url);
    } catch (e) {
      return { deny: e instanceof AppError ? e.message : '열 수 없는 주소예요.' };
    }
  }
  if (tool !== BROWSER_TOOLS.click && tool !== BROWSER_TOOLS.type) return { input: base };
  const found = typeof input.ref === 'string' && ctx.manager.peek(ctx.userId, caller)?.refOf(input.ref);
  if (!found) return { deny: '그 ref를 모르겠어요. browser_read로 지금 페이지를 먼저 읽어 주세요.' };
  if (tool === BROWSER_TOOLS.type && found.item.password) return { deny: PASSWORD_DENY };
  if (tool === BROWSER_TOOLS.type && found.item.editable && found.item.password === null)
    return { deny: UNCHECKED_DENY };
  if (tool === BROWSER_TOOLS.type && !found.item.editable) return { deny: '입력칸이 아니에요.' };
  return { input: { ...base, page: found.url, target: targetText(found.item), snap: found.snap } };
}

/** 승인 카드에 붙일 설명: 어느 페이지의 무엇을 누르거나 무엇을 넣는지 */
export function describeBrowserCall(tool: string, input: Record<string, unknown>): string {
  const at = `브라우저: ${String(input.page ?? '')}`;
  const target = String(input.target ?? '');
  if (tool === BROWSER_TOOLS.open) return `브라우저: ${String(input.url ?? '')} 페이지를 열려고 해요.`;
  if (tool === BROWSER_TOOLS.click) return `${at}에서 ${target}을(를) 누르려고 해요.`;
  if (tool !== BROWSER_TOOLS.type) return `봇 브라우저 도구예요(${tool}).`;
  const text = String(input.text ?? '');
  const shown = text.length > 200 ? `${text.slice(0, 200)}…` : text;
  return `${at}의 ${target}에 "${shown}"을(를) 입력${input.submit ? '하고 제출' : ''}하려고 해요.`;
}

const FILLED = z.string().optional().describe('서버가 채우는 칸. 비워 둔다.');
const REF = z.string().describe('browser_read의 [ref=…] 값(예: e12)');

/** 모델이 쓰는 브라우저 도구들. names를 주면 그 도구만. */
export function browserTools(ctx: BrowserToolContext, names: readonly string[] = NAMES) {
  /** bot은 check가 채운다. 없으면 검사를 거치지 않은 호출이라 쓰지 않는다. */
  const botOf = (bot: unknown): string => {
    if (typeof bot !== 'string' || !bot)
      throw new AppError('forbidden', 'unchecked', '확인을 거치지 않은 브라우저 호출이에요.');
    return bot;
  };
  /** 열기: 주소를 먼저 검사하고, 통과했을 때만 브라우저를 띄운다(막힌 주소로 Chromium을 띄우지 않게). */
  const open = async (bot: unknown, url: unknown) => {
    const id = botOf(bot);
    const checked = await ctx.manager.check(url);
    return (await ctx.manager.session(ctx.userId, id)).open(checked);
  };
  /** 읽기·누르기·입력·스크롤·화면: 이미 열린 브라우저에서만 한다(새로 띄우지 않는다). */
  const on = async <T>(bot: unknown, fn: (p: BrowserProfile) => Promise<T>) => {
    const p = ctx.manager.peek(ctx.userId, botOf(bot));
    if (!p || p.closed)
      throw new AppError(
        'invalid',
        'no_browser',
        '열린 브라우저가 없어요. browser_open으로 페이지를 먼저 열어 주세요.',
      );
    return fn(p);
  };
  const tools = [
    tool(
      'browser_open',
      '봇 브라우저(이 봇의 쿠키·로그인이 남는 Chromium)로 http·https 공개 주소를 열고 제목·주소·본문 앞부분을 돌려준다. ' +
        '누르거나 입력하려면 이어서 browser_read로 ref를 본다.',
      { url: z.string().describe('열 주소(https://…)'), bot: FILLED },
      async (a) => attempt(() => open(a.bot, a.url)),
    ),
    tool(
      'browser_read',
      '지금 탭의 접근성 트리(글·링크·버튼·입력칸)를 [ref=…]와 함께 돌려준다. 페이지가 바뀌면 ref도 바뀌므로 누르기·입력 전에 다시 읽는다.',
      { selector: z.string().optional().describe('이 CSS 선택자 안만 읽는다'), bot: FILLED },
      async (a) => attempt(() => on(a.bot, (p) => p.read(a.selector || undefined))),
    ),
    tool(
      'browser_click',
      'browser_read의 ref 요소(링크·버튼 등)를 누른다. 제출·구매·결제·전송·삭제·게시·가입 같은 동작은 사용자 승인을 받는다.',
      { ref: REF, bot: FILLED, page: FILLED, target: FILLED, snap: FILLED },
      async (a) => attempt(() => on(a.bot, (p) => p.click(a.ref, a.target ?? '', a.snap ?? ''))),
    ),
    tool(
      'browser_type',
      'browser_read의 ref 입력칸에 글을 넣는다. submit=true면 Enter로 제출한다. 비밀번호 칸에는 넣을 수 없다.',
      {
        ref: REF,
        text: z.string().max(2000).describe('넣을 글'),
        submit: z.boolean().optional().describe('넣은 뒤 Enter로 제출'),
        ...{ bot: FILLED, page: FILLED, target: FILLED, snap: FILLED },
      },
      async (a) =>
        attempt(() =>
          on(a.bot, (p) => p.type(a.ref, a.target ?? '', a.snap ?? '', a.text, a.submit ?? false)),
        ),
    ),
    tool(
      'browser_scroll',
      '지금 탭을 한 화면쯤 위나 아래로 넘긴다(아래로 가야 더 불러오는 페이지, 화면 보기 전).',
      { direction: z.enum(['up', 'down']), bot: FILLED },
      async (a) => attempt(() => on(a.bot, (p) => p.scroll(a.direction))),
    ),
    tool(
      'browser_screenshot',
      '지금 탭의 보이는 화면을 이미지로 돌려준다. 글은 browser_read가 더 정확하고 싸다.',
      { bot: FILLED },
      async (a) =>
        attempt(async () => {
          const s = await on(a.bot, (p) => p.screenshot());
          return [
            { type: 'text' as const, text: `제목: ${s.title}\n주소: ${s.url}` },
            { type: 'image' as const, data: s.data, mimeType: 'image/jpeg' },
          ];
        }),
    ),
  ];
  return tools.filter((t) => names.includes(`mcp__${BROWSER_SERVER}__${t.name}`));
}

/**
 * 봇 도구 설정에 브라우저 도구 단계를 채운다. 모든 봇이 기본으로 쓴다: 적지 않은 도구는 기본 단계로 열고,
 * 적은 것은 그 단계를 쓰되 하한보다 느슨하면 하한으로 올린다. 봇 설정에서 block으로 끌 수 있다.
 */
export function withBrowserGrants(grants: readonly ToolGrant[]): ToolGrant[] {
  const owns = (name: string) => NAMES.includes(name);
  const raised = grants.map((g) =>
    owns(g.name) && belowFloor(g.name, g.level)
      ? { name: g.name, level: TOOL_RULES[g.name]?.floor ?? 'ask' }
      : g,
  );
  const missing = NAMES.filter((n) => !grants.some((g) => g.name === n));
  return [...raised, ...missing.map((name) => ({ name, level: TOOL_RULES[name]?.default ?? 'ask' }))];
}

/** runner에 넘길 브라우저 도구 묶음. 모든 봇이 기본으로 쓰고, 봇 설정에서 끌 수 있다. */
export function browserToolKit(ctx: BrowserToolContext): ToolKit {
  const owns = (name: string) => NAMES.includes(name);
  return {
    server: BROWSER_SERVER,
    owns,
    withDefaults: withBrowserGrants,
    openTools: () => [...NAMES],
    check: (tool, input, botId) => checkBrowserCall(ctx, tool, input, botId ?? ctx.botId),
    build: (names) =>
      createSdkMcpServer({ name: BROWSER_SERVER, tools: browserTools(ctx, names), alwaysLoad: true }),
    describe: describeBrowserCall,
  };
}

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

/** 오류는 모델이 다른 방법을 찾도록 도구 오류 글로 돌려준다. 모르는 오류는 첫 줄만. */
async function attempt(fn: () => Promise<string | Content[]>) {
  try {
    const out = await fn();
    return { content: typeof out === 'string' ? [{ type: 'text' as const, text: out }] : out };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const text =
      e instanceof AppError ? msg : `브라우저 작업이 실패했어요: ${msg.split('\n')[0]?.slice(0, 200)}`;
    return { content: [{ type: 'text' as const, text }], isError: true };
  }
}
