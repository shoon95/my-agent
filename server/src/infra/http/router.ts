import type { IncomingMessage, ServerResponse } from 'node:http';
import { AppError, type ErrorKind } from '../../core/errors.ts';

/** U는 로그인한 회원 타입이다. http는 회원이 무엇인지 모르고 authenticate가 돌려준 값을 넘길 뿐이다. */
export type Ctx<U> = {
  req: IncomingMessage;
  res: ServerResponse;
  params: Record<string, string>;
  url: URL;
  /** 로그인한 회원 */
  user: U;
};

export type Handler<U> = (ctx: Ctx<U>) => unknown | Promise<unknown>;
/** 로그인 없이 여는 경로의 핸들러. user가 없다는 것을 타입으로 막는다. */
export type PublicHandler = (ctx: Omit<Ctx<unknown>, 'user'>) => unknown | Promise<unknown>;

type Route<U> = { method: string; parts: string[]; handler: Handler<U>; public: boolean };

/** 규칙 오류 종류 → HTTP 상태 코드. 응답 본문 모양({error:{code,message}})은 HttpError와 같다. */
export const STATUS_OF: Record<ErrorKind, number> = {
  invalid: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  too_many: 429,
};

/** 요청 처리(경로, 본문 읽기)에서만 쓰는 오류. 규칙 코드는 AppError를 던진다. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** 작은 라우터. 경로의 `:이름` 조각은 params로 받는다. public이 아닌 경로는 로그인 세션이 있어야 한다. */
export class Router<U> {
  private routes: Route<U>[] = [];
  private readonly authenticate: (authorization: string | undefined) => U | null;
  private readonly corsOrigins: Set<string>;

  constructor(authenticate: (authorization: string | undefined) => U | null, corsOrigins: string[] = []) {
    this.authenticate = authenticate;
    this.corsOrigins = new Set(corsOrigins);
  }

  get(path: string, handler: Handler<U>) {
    return this.add('GET', path, handler, false);
  }

  post(path: string, handler: Handler<U>) {
    return this.add('POST', path, handler, false);
  }

  put(path: string, handler: Handler<U>) {
    return this.add('PUT', path, handler, false);
  }

  patch(path: string, handler: Handler<U>) {
    return this.add('PATCH', path, handler, false);
  }

  delete(path: string, handler: Handler<U>) {
    return this.add('DELETE', path, handler, false);
  }

  /** 로그인 없이 여는 경로(헬스 체크, 가입, 로그인) */
  publicGet(path: string, handler: PublicHandler) {
    return this.add('GET', path, handler as Handler<U>, true);
  }

  publicPost(path: string, handler: PublicHandler) {
    return this.add('POST', path, handler as Handler<U>, true);
  }

  private add(method: string, path: string, handler: Handler<U>, isPublic: boolean) {
    this.routes.push({ method, parts: split(path), handler, public: isPublic });
    return this;
  }

  handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    // 허용한 출처(웹 앱)에서 온 브라우저 요청만 CORS 헤더를 붙인다.
    const origin = req.headers.origin;
    if (origin && this.corsOrigins.has(origin)) {
      res.setHeader('access-control-allow-origin', origin);
      // last-event-id: 웹 앱이 이벤트 채널(/v1/events)에 다시 붙을 때 놓친 위치를 보낸다.
      res.setHeader('access-control-allow-headers', 'authorization, content-type, accept, last-event-id');
      res.setHeader('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE');
      res.setHeader('vary', 'origin');
      if (req.method === 'OPTIONS') {
        res.writeHead(204).end();
        return;
      }
    }
    try {
      // 잘못된 형식의 경로(예: `GET //`)는 URL 해석에서 예외가 난다. try 안에서 400으로 답해야 서버가 꺼지지 않는다.
      let url: URL;
      try {
        url = new URL(req.url ?? '/', 'http://localhost');
      } catch {
        throw new HttpError(400, 'bad_request', '요청 경로를 읽을 수 없어요.');
      }
      const found = this.match(req.method ?? 'GET', url.pathname);
      if (!found) throw new HttpError(404, 'not_found', '없는 경로예요.');
      const user = found.route.public ? null : this.authenticate(req.headers.authorization);
      if (!found.route.public && !user) {
        throw new HttpError(401, 'unauthorized', '로그인이 필요해요.');
      }
      const body = await found.route.handler({ req, res, params: found.params, url, user: user as U });
      if (!res.headersSent && body !== undefined) sendJson(res, 200, body);
    } catch (e) {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (e instanceof HttpError) {
        sendJson(res, e.status, { error: { code: e.code, message: e.message } });
      } else if (e instanceof AppError) {
        sendJson(res, STATUS_OF[e.kind], { error: { code: e.code, message: e.message } });
      } else {
        console.error(e);
        sendJson(res, 500, { error: { code: 'internal', message: '서버 오류가 났어요.' } });
      }
    }
  };

  private match(method: string, pathname: string) {
    const parts = split(pathname);
    for (const route of this.routes) {
      if (route.method !== method || route.parts.length !== parts.length) continue;
      const params: Record<string, string> = {};
      const ok = route.parts.every((p, i) => {
        if (p.startsWith(':')) {
          params[p.slice(1)] = decodeURIComponent(parts[i]);
          return true;
        }
        return p === parts[i];
      });
      if (ok) return { route, params };
    }
    return null;
  }
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

/** 요청 본문을 JSON으로 읽는다. 1MB를 넘으면 413, JSON이 아니면 400. */
export async function readJson<T>(req: IncomingMessage, limit = 1_000_000): Promise<T> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, 'too_large', '요청 본문이 너무 커요.');
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as T;
  } catch {
    throw new HttpError(400, 'bad_json', '요청 본문이 JSON이 아니에요.');
  }
}

/** Server-Sent Events 응답을 연다. 반환한 함수로 이벤트를 보낸다(id를 주면 `id:` 줄을 붙인다). 연결이 끊겼으면 false. */
export function openSse(res: ServerResponse): (event: string, data: unknown, id?: string) => boolean {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  res.flushHeaders();
  return (event, data, id) => {
    if (res.destroyed || res.writableEnded) return false;
    res.write(`${id ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    return true;
  };
}

function split(path: string): string[] {
  return path.split('/').filter(Boolean);
}

/**
 * 로그인 시도 제한에 쓸 접속 주소. 믿을 수 있는 프록시(EC2 Caddy 등)에서 온 요청이면
 * X-Forwarded-For를 오른쪽부터 읽어 프록시가 아닌 첫 주소를 쓴다. 그 밖에는 헤더를 믿지 않는다(위조 가능).
 */
export function clientAddress(
  remote: string | undefined,
  forwardedFor: string | string[] | undefined,
  trustedProxies: readonly string[],
): string {
  const direct = remote ?? 'unknown';
  if (!trustedProxies.includes(direct) || !forwardedFor) return direct;
  const hops = (Array.isArray(forwardedFor) ? forwardedFor.join(',') : forwardedFor)
    .split(',')
    .map((h) => h.trim())
    .filter(Boolean);
  for (let i = hops.length - 1; i >= 0; i--) {
    if (!trustedProxies.includes(hops[i] as string)) return hops[i] as string;
  }
  return direct;
}
