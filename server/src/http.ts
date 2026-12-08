import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

export type Ctx = {
  req: IncomingMessage;
  res: ServerResponse;
  params: Record<string, string>;
  url: URL;
};

export type Handler = (ctx: Ctx) => unknown | Promise<unknown>;

type Route = { method: string; parts: string[]; handler: Handler; public: boolean };

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** 작은 라우터. 경로의 `:이름` 조각은 params로 받는다. public이 아닌 경로는 앱 토큰이 맞아야 한다. */
export class Router {
  private routes: Route[] = [];
  private readonly appToken: string;

  constructor(appToken: string) {
    this.appToken = appToken;
  }

  get(path: string, handler: Handler, opts: { public?: boolean } = {}) {
    return this.add('GET', path, handler, opts);
  }

  post(path: string, handler: Handler, opts: { public?: boolean } = {}) {
    return this.add('POST', path, handler, opts);
  }

  patch(path: string, handler: Handler, opts: { public?: boolean } = {}) {
    return this.add('PATCH', path, handler, opts);
  }

  delete(path: string, handler: Handler, opts: { public?: boolean } = {}) {
    return this.add('DELETE', path, handler, opts);
  }

  private add(method: string, path: string, handler: Handler, opts: { public?: boolean }) {
    this.routes.push({ method, parts: split(path), handler, public: opts.public ?? false });
    return this;
  }

  handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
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
      if (!found.route.public && !tokenOk(req.headers.authorization, this.appToken)) {
        throw new HttpError(401, 'unauthorized', '앱 토큰이 없거나 맞지 않아요.');
      }
      const body = await found.route.handler({ req, res, params: found.params, url });
      if (!res.headersSent && body !== undefined) sendJson(res, 200, body);
    } catch (e) {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (e instanceof HttpError) {
        sendJson(res, e.status, { error: { code: e.code, message: e.message } });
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

/** Server-Sent Events 응답을 연다. 반환한 함수로 이벤트를 보낸다. 연결이 끊겼으면 false. */
export function openSse(res: ServerResponse): (event: string, data: unknown) => boolean {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  res.flushHeaders();
  return (event, data) => {
    if (res.destroyed || res.writableEnded) return false;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    return true;
  };
}

function split(path: string): string[] {
  return path.split('/').filter(Boolean);
}

/** `Authorization: Bearer <토큰>`을 시간 차이로 추측할 수 없게 비교한다. */
export function tokenOk(header: string | undefined, expected: string): boolean {
  const m = /^Bearer (.+)$/.exec(header ?? '');
  if (!m) return false;
  const a = Buffer.from(m[1]);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
