import type { ToolGrant, ToolLevel, ToolOption } from '../bots/api';
import { belowFloor, LEVEL_LABEL, type Levels } from '../bots/form.ts';
import type { Connection, ConnectionAuth, ConnectionInput, McpTool } from './api';

/** 글자 수 상한(서버 connections/store.ts·address.ts와 같다) */
export const LIMITS = { name: 40, url: 2048, token: 4096 } as const;
export const DEFAULT_HEADER = 'Authorization';
/** HTTP 헤더 이름 규칙(서버와 같다) */
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;

export type ConnectionField = 'name' | 'url' | 'header' | 'token';
export type ConnectionErrors = Partial<Record<ConnectionField, string>>;
/** 추가 화면에 쓰는 값. useToken이 꺼져 있으면 헤더·토큰은 보내지 않는다. */
export type ConnectionDraft = { name: string; url: string; useToken: boolean; header: string; token: string };

export const emptyConnection = (): ConnectionDraft => ({ name: '', url: '', useToken: false, header: DEFAULT_HEADER, token: '' });

const count = (s: string) => [...s].length;
const HEADER_TEXT = '헤더 이름은 영문·숫자·기호로 적어 주세요(예: Authorization, X-API-Key).';
const TOKEN_TEXT = `토큰은 영문·숫자·기호로 된 ${LIMITS.token}자 이하여야 해요.`;

export function checkName(v: string): string | null {
  const s = v.trim();
  if (!s) return '이름을 적어 주세요.';
  return count(s) > LIMITS.name ? `이름은 ${LIMITS.name}자까지예요.` : null;
}

/** 주소 검사. 내부망 주소인지는 서버가 DNS까지 보고 판단한다. */
export function checkUrl(v: string): string | null {
  const s = v.trim();
  if (!s) return 'MCP 서버 주소를 넣어 주세요.';
  if (s.length > LIMITS.url) return `주소는 ${LIMITS.url}자까지예요.`;
  if (!/^https:\/\//i.test(s)) return 'https://로 시작하는 주소만 쓸 수 있어요.';
  if (/\s/.test(s) || !hostOf(s)) return '주소 형식이 아니에요. 서비스가 알려 준 주소를 그대로 붙여 넣어 주세요.';
  if (/^https:\/\/[^/?#]*@/i.test(s)) return '주소에 아이디·비밀번호를 넣지 말고 토큰 칸을 쓰세요.';
  return null;
}

/** 헤더 이름과 토큰 검사(오류는 칸별로). 연결이 스스로 쓰는 헤더(Host 등)는 서버가 거절한다. */
export function checkAuth(header: string, token: string): ConnectionErrors {
  const out: ConnectionErrors = {};
  const h = header.trim();
  if (!HEADER_NAME.test(h)) out.header = HEADER_TEXT;
  if (!token.trim()) out.token = '토큰을 넣어 주세요.';
  else if (token.length > LIMITS.token || !/^[\x20-\x7E]+$/.test(token)) out.token = TOKEN_TEXT;
  return out;
}

/** 보낼 인증. 헤더가 기본값이면 빼서 서버 기본을 따른다. */
export const authOf = (header: string, token: string): ConnectionAuth =>
  header.trim() === DEFAULT_HEADER ? { token: token.trim() } : { header: header.trim(), token: token.trim() };

/** 보내기 전 검사. 맞으면 다듬은 값 */
export function validateConnection(d: ConnectionDraft): { ok: true; input: ConnectionInput } | { ok: false; errors: ConnectionErrors } {
  const found: ConnectionErrors = d.useToken ? checkAuth(d.header, d.token) : {};
  const name = checkName(d.name);
  const url = checkUrl(d.url);
  if (name) found.name = name;
  if (url) found.url = url;
  if (Object.keys(found).length) return { ok: false, errors: found };
  const input: ConnectionInput = { name: d.name.trim(), url: d.url.trim() };
  if (d.useToken) input.auth = authOf(d.header, d.token);
  return { ok: true, input };
}

/** 주소의 호스트만(목록에 보일 것). 경로·쿼리에는 키가 들어 있을 수 있어 보이지 않는다. */
export function hostOf(url: string): string {
  return /^[a-z][a-z0-9+.-]*:\/\/(?:[^/?#@]*@)?(\[[^\]]+\]|[^/?#:]+)/i.exec(url.trim())?.[1]?.toLowerCase() ?? '';
}

/** 만들기·고치기 실패(400·409·503)를 화면 문구와 칸으로 */
export function saveError(code: string, message: string): { field: ConnectionField | null; text: string } {
  if (code === 'private_address')
    return { field: 'url', text: '집·회사 안 네트워크나 이 기기(localhost) 주소는 연결할 수 없어요. 인터넷에서 열리는 주소를 넣어 주세요.' };
  if (code === 'bad_url') return { field: 'url', text: message };
  if (code === 'secrets_unavailable')
    return { field: 'token', text: '서버에 토큰을 암호화해 둘 키(SECRETS_KEY)가 없어 토큰을 저장할 수 없어요. 서버 설정을 먼저 해 주세요.' };
  if (code === 'bad_connection') {
    if (message.startsWith('auth.header')) return { field: 'header', text: HEADER_TEXT };
    if (message.startsWith('auth.token')) return { field: 'token', text: TOKEN_TEXT };
    if (message.startsWith('이름')) return { field: 'name', text: message };
  }
  return { field: null, text: message };
}

/** 도구 목록을 받지 못한 까닭(만들기·다시 받기의 toolsError) */
export type FetchProblem = 'unreachable' | 'auth' | 'reauth' | 'status' | 'timeout' | 'redirect' | 'reply' | 'secret' | 'blocked' | 'other';
export const FETCH_TEXT: Record<FetchProblem, string> = {
  unreachable: 'MCP 서버에 닿지 못했어요. 주소가 맞는지, 그 서비스가 열려 있는지 확인해 주세요.',
  auth: '서버가 인증을 거절했어요. 로그인으로 연결하거나, 서비스에서 받은 토큰을 넣어 주세요.',
  reauth: '서비스 로그인이 끝났어요. 다시 로그인해 주세요.',
  status: 'MCP 서버가 오류로 답했어요. 잠시 뒤 다시 받아 보세요.',
  timeout: 'MCP 서버가 제때 답하지 않았어요. 잠시 뒤 다시 받아 보세요.',
  redirect: 'MCP 서버가 다른 주소로 보냈어요. 연결을 끊고 최종 주소로 다시 추가해 주세요.',
  reply: 'MCP 서버의 답을 읽지 못했어요. MCP 서버 주소가 맞는지 확인해 주세요.',
  secret: '저장한 토큰을 열 수 없어요. 토큰을 다시 넣어 주세요.',
  blocked: '지금은 이 주소로 연결할 수 없어요. 내부망 주소로 바뀌었거나 호스트를 찾지 못했어요.',
  other: '도구 목록을 받지 못했어요. 잠시 뒤 다시 받아 보세요.',
};
export const isFetchProblem = (v: unknown): v is FetchProblem => typeof v === 'string' && Object.hasOwn(FETCH_TEXT, v);

const PROBLEM_OF: Record<string, FetchProblem> = {
  mcp_unreachable: 'unreachable', mcp_timeout: 'timeout', mcp_redirect: 'redirect', mcp_bad_response: 'reply', mcp_error: 'reply',
  secret_unreadable: 'secret', private_address: 'blocked', bad_url: 'blocked', oauth_reauth_required: 'reauth',
};
export function fetchProblem(code: string, message: string): FetchProblem {
  if (code === 'mcp_status') return /\b40[13]\b/.test(message) ? 'auth' : 'status';
  return Object.hasOwn(PROBLEM_OF, code) ? PROBLEM_OF[code] : 'other';
}

/** 목록·연결 화면의 도구 요약 */
export const toolCountText = (c: Pick<Connection, 'tools'>) => (c.tools === null ? '도구 목록 없음' : `도구 ${c.tools.length}개`);
export const botCountText = (n: number) => (n ? `봇 ${n}개` : '쓰는 봇 없음');
/** 이 연결을 고른 봇 수 */
export const botsUsing = (bots: { connectionIds: number[] }[], id: number) => bots.filter((b) => b.connectionIds.includes(id)).length;
/** 허브의 연결 요약 */
export const botConnectionSummary = (ids: number[]) => (ids.length ? `${ids.length}개` : '없음');

/** 연결 하나를 켜거나 끈 id 목록(서버처럼 id 순, 중복 없음) */
export function toggleId(ids: number[], id: number, on: boolean): number[] {
  return [...new Set(on ? [...ids, id] : ids.filter((x) => x !== id))].sort((a, b) => a - b);
}

/** 도구에 붙이는 표시. 지울 수 있다고 밝힌 도구가 읽기 전용보다 앞선다(서버 규칙과 같다). */
export const toolTag = (t: McpTool) => (t.destructiveHint === true ? '지울 수 있음' : t.readOnlyHint === true ? '읽기 전용' : null);

/** 봇 도구 설정에 쓰는 이름 mcp__c<id>__<도구>(서버 kit.ts toolName과 같다) */
export const toolName = (id: number, tool: string) => `mcp__c${id}__${tool.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

/** 연결 도구의 기본 단계와 하한(서버 kit.ts toolRule과 같다): 지우기는 내 승인만, 읽기 전용은 바로까지, 나머지는 확인 후까지 */
export function toolRule(t: McpTool): { default: ToolLevel; floor: ToolLevel } {
  if (t.destructiveHint === true) return { default: 'ask', floor: 'ask' };
  if (t.readOnlyHint === true) return { default: 'review', floor: 'always' };
  return { default: 'ask', floor: 'review' };
}

/** 연결의 도구를 단계 고르기(ToolRow)에 넣을 모양으로 */
export function toolOptions(c: Connection): ToolOption[] {
  return (c.tools ?? []).map((t) => ({ name: toolName(c.id, t.name), label: t.name, summary: t.description, ...toolRule(t) }));
}

const optionsOf = (connections: Connection[]) => connections.flatMap(toolOptions);

/** 봇 도구 설정을 연결 도구마다의 단계로. 적지 않은 도구는 기본 단계, 하한보다 느슨하게 적힌 것은 하한으로 올린다(서버 실행과 같다). */
export function connectionLevels(tools: ToolGrant[], connections: Connection[]): Levels {
  const set = new Map(tools.map((g) => [g.name, g.level]));
  const level = (o: ToolOption, l = set.get(o.name)) => (l === undefined ? o.default : belowFloor(l, o.floor) ? o.floor : l);
  return Object.fromEntries(optionsOf(connections).map((o) => [o.name, level(o)]));
}

/** 보낼 도구 목록: 기본 도구와 목록에서 빠진 연결 도구는 적힌 그대로, 연결 도구는 기본과 다른 것만(적지 않으면 서버가 기본으로 연다) */
export function connectionGrants(levels: Levels, base: ToolGrant[], connections: Connection[]): ToolGrant[] {
  const opts = optionsOf(connections);
  const known = new Set(opts.map((o) => o.name));
  const custom = opts.filter((o) => levels[o.name] !== undefined && levels[o.name] !== o.default);
  return [...base.filter((g) => !known.has(g.name)), ...custom.map((o) => ({ name: o.name, level: levels[o.name] }))];
}

/** 하한보다 느슨한 연결 도구가 있으면 그 까닭 */
export function connectionLevelsError(levels: Levels, connections: Connection[]): string | null {
  const low = optionsOf(connections).find((o) => levels[o.name] && belowFloor(levels[o.name], o.floor));
  return low ? `'${low.label}' 도구는 '${LEVEL_LABEL[low.floor]}'보다 느슨하게 둘 수 없어요.` : null;
}

/** 봇 연결 화면에서 보낼 것: 바뀐 것만. 둘 다 없으면 빈 객체 */
type BotPatch = { connectionIds?: number[]; tools?: ToolGrant[] };
export function botConnectionsPatch(bot: { tools: ToolGrant[]; connectionIds: number[] }, connections: Connection[], ids: number[], levels: Levels): BotPatch {
  const out: BotPatch = {};
  const sorted = toggleId(ids, 0, false);
  if (sorted.join() !== toggleId(bot.connectionIds, 0, false).join()) out.connectionIds = sorted;
  const next = connectionGrants(levels, bot.tools, connections);
  const before = connectionGrants(connectionLevels(bot.tools, connections), bot.tools, connections);
  if (JSON.stringify(next) !== JSON.stringify(before)) out.tools = next;
  return out;
}
