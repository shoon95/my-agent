import { AppError } from '../../core/errors.ts';

/**
 * 원격 MCP 서버(Streamable HTTP)에서 도구 목록만 받는 최소 클라이언트.
 * initialize → notifications/initialized → tools/list 순서로 JSON-RPC를 보내고, 답은 JSON이든 SSE든 받는다.
 * 실제 도구 호출은 Claude Agent SDK가 한다. 여기서는 사용자에게 보여 주고 기본 권한을 정할 목록만 받는다.
 */

/** 저장하는 도구 한 개. 힌트는 서버가 준 값 그대로이고(없으면 뺀다) 믿을 수 있는 값은 아니다. */
export type McpTool = {
  name: string;
  description: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
};

export type McpFetch = (url: string, init: RequestInit) => Promise<Response>;
export type ListOptions = { fetch?: McpFetch; timeoutMs?: number; maxBytes?: number; maxTools?: number };

/** 목록 받기 전체(요청 세 번 이상)에 쓰는 시간 */
export const LIST_TIMEOUT_MS = 10_000;
/** 응답 하나의 최대 크기 */
export const MAX_RESPONSE_BYTES = 1_000_000;
/** 저장하는 도구 수. 넘는 도구는 버리고, 실행 때 부르면 목록에 없는 도구로 본다. */
export const MAX_TOOLS = 100;
const MAX_DESCRIPTION = 500;
const MAX_PAGES = 5;
const PROTOCOL_VERSION = '2025-06-18';

type RpcReply = { id?: unknown; result?: unknown; error?: { code?: unknown } };

/** 실패 이유. 메시지에 주소·헤더·응답 원문을 넣지 않는다(토큰이 섞일 수 있다). */
const fail = (code: string, message: string) => new AppError('invalid', code, message);
const badReply = () => fail('mcp_bad_response', 'MCP 서버의 답을 읽을 수 없어요.');

/** headers는 인증 헤더처럼 연결이 붙이는 것. 실패하면 AppError(code가 mcp_로 시작). */
export async function listTools(
  url: URL,
  headers: Record<string, string>,
  opts: ListOptions = {},
): Promise<McpTool[]> {
  const doFetch = opts.fetch ?? fetch;
  const maxBytes = opts.maxBytes ?? MAX_RESPONSE_BYTES;
  const maxTools = opts.maxTools ?? MAX_TOOLS;
  const signal = AbortSignal.timeout(opts.timeoutMs ?? LIST_TIMEOUT_MS);
  const sent: Record<string, string> = {
    ...headers,
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  };
  let nextId = 0;

  const rpc = async (method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const notify = method.startsWith('notifications/');
    const id = notify ? undefined : ++nextId;
    let res: Response;
    try {
      res = await doFetch(url.href, {
        method: 'POST',
        headers: sent,
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        // 리다이렉트는 따라가지 않는다(검사한 주소 밖으로 토큰이 나가지 않게).
        redirect: 'manual',
        signal,
      });
    } catch {
      throw signal.aborted ? timeout() : fail('mcp_unreachable', 'MCP 서버에 연결하지 못했어요.');
    }
    if (res.status >= 300 && res.status < 400)
      throw fail('mcp_redirect', 'MCP 서버가 다른 주소로 보냈어요. 최종 주소로 다시 추가해 주세요.');
    if (!res.ok) {
      const auth = res.status === 401 || res.status === 403 ? ' 토큰을 확인해 주세요.' : '';
      throw fail('mcp_status', `MCP 서버가 ${res.status} 오류로 답했어요.${auth}`);
    }
    const session = res.headers.get('mcp-session-id');
    if (session && !sent['mcp-session-id']) {
      if (!/^[\x21-\x7e]{1,256}$/.test(session)) throw badReply();
      sent['mcp-session-id'] = session;
    }
    if (id === undefined) {
      await res.body?.cancel().catch(() => {});
      return {};
    }
    const reply = await readReply(res, id, maxBytes, signal);
    if (reply.error) {
      const code = typeof reply.error.code === 'number' ? reply.error.code : '?';
      throw fail('mcp_error', `MCP 서버가 ${method} 요청을 거절했어요(코드 ${code}).`);
    }
    if (!reply.result || typeof reply.result !== 'object') throw badReply();
    return reply.result as Record<string, unknown>;
  };

  try {
    const init = await rpc('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'my-agent', version: '1' },
    });
    if (typeof init.protocolVersion === 'string' && /^[\w.-]{1,32}$/.test(init.protocolVersion))
      sent['mcp-protocol-version'] = init.protocolVersion;
    await rpc('notifications/initialized');
    const tools: McpTool[] = [];
    const seen = new Set<string>();
    let cursor: unknown;
    for (let page = 0; page < MAX_PAGES && tools.length < maxTools; page++) {
      const r = await rpc('tools/list', typeof cursor === 'string' ? { cursor } : {});
      if (!Array.isArray(r.tools)) throw badReply();
      for (const t of r.tools) {
        if (tools.length >= maxTools) break;
        const tool = toTool(t);
        if (tool && !seen.has(tool.name)) {
          seen.add(tool.name);
          tools.push(tool);
        }
      }
      cursor = r.nextCursor;
      if (typeof cursor !== 'string' || !cursor) break;
    }
    return tools.slice(0, maxTools);
  } finally {
    // 서버가 세션을 만들었으면 끝낸다. 실패해도 상관없다.
    if (sent['mcp-session-id'])
      void doFetch(url.href, {
        method: 'DELETE',
        headers: sent,
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
      }).catch(() => {});
  }
}

const timeout = () => fail('mcp_timeout', 'MCP 서버가 제때 답하지 않았어요.');

/** id에 대한 답을 읽는다. JSON은 끝까지, SSE는 그 답이 오면 바로 멈춘다. 크기를 넘으면 실패. */
async function readReply(
  res: Response,
  id: number,
  maxBytes: number,
  signal: AbortSignal,
): Promise<RpcReply> {
  const type = res.headers.get('content-type') ?? '';
  const sse = type.includes('text/event-stream');
  if (!sse && !type.includes('application/json')) throw badReply();
  const reader = res.body?.getReader();
  if (!reader) throw badReply();
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (value) {
        size += value.byteLength;
        if (size > maxBytes) throw fail('mcp_too_large', 'MCP 서버의 답이 너무 커요.');
        text += decoder.decode(value, { stream: true });
      }
      if (sse) {
        const events = text.split(/\r?\n\r?\n/);
        text = done ? '' : (events.pop() ?? '');
        for (const ev of events) {
          const data = ev
            .split(/\r?\n/)
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).replace(/^ /, ''))
            .join('\n');
          const reply = data ? pick(parse(data), id) : undefined;
          if (reply) return reply;
        }
      }
      if (done) break;
    }
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw signal.aborted ? timeout() : badReply();
  } finally {
    void reader.cancel().catch(() => {});
  }
  const reply = sse ? undefined : pick(parse(text), id);
  if (!reply) throw badReply();
  return reply;
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** 받은 JSON(하나 또는 묶음)에서 id에 대한 답만 고른다. 서버가 보낸 알림·요청은 건너뛴다. */
function pick(v: unknown, id: number): RpcReply | undefined {
  const all = Array.isArray(v) ? v : [v];
  return all.find(
    (m): m is RpcReply => !!m && typeof m === 'object' && m.id === id && ('result' in m || 'error' in m),
  );
}

function toTool(t: unknown): McpTool | undefined {
  if (!t || typeof t !== 'object') return undefined;
  const { name, description, annotations } = t as {
    name?: unknown;
    description?: unknown;
    annotations?: unknown;
  };
  if (typeof name !== 'string' || !name || name.length > 128) return undefined;
  const a = (annotations && typeof annotations === 'object' ? annotations : {}) as Record<string, unknown>;
  const desc = typeof description === 'string' ? [...description] : [];
  const tool: McpTool = {
    name,
    description:
      desc.length > MAX_DESCRIPTION ? `${desc.slice(0, MAX_DESCRIPTION).join('')}…` : desc.join(''),
  };
  if (typeof a.readOnlyHint === 'boolean') tool.readOnlyHint = a.readOnlyHint;
  if (typeof a.destructiveHint === 'boolean') tool.destructiveHint = a.destructiveHint;
  return tool;
}
