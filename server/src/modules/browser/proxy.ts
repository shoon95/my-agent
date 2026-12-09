import { randomBytes } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { AppError } from '../../core/errors.ts';
import { checkHost, type UrlPolicy } from '../connections/address.ts';

const MAX_URL = 2048;
/** 호스트 판정을 기억하는 시간. 한 페이지가 같은 호스트에 하위 요청을 수십 번 보내도 DNS는 한 번만 본다. */
const CACHE_MS = 60_000;
const CACHE_MAX = 500;
/** 오가는 데이터가 없으면 끊는 시간 */
const IDLE_MS = 60_000;
const BLOCKED_BODY = '봇 브라우저가 막은 주소예요(내부망·사설 주소는 열 수 없어요).';
/**
 * 검사 프록시가 막은 응답에만 붙는 헤더와 값. 값은 서버를 켤 때마다 새로 만들어 바깥 사이트가 흉내 낼 수 없다.
 * 페이지 열기는 이 헤더로 막힘을 알아채고 본문을 기다리지 않는다.
 */
export const BLOCK_HEADER = 'x-bot-browser-blocked';
export const BLOCK_MARK = randomBytes(12).toString('hex');

const bad = (message: string) => new AppError('invalid', 'bad_url', message);

/**
 * 주소 모양 검사(DNS는 보지 않는다): 문자열·길이, http·https, 아이디·비밀번호 없음. 통과하지 못하면 AppError.
 * 오류에 주소를 넣지 않는다. 브라우저 열기 검사(검토·승인 카드보다 먼저)와 UrlGuard가 함께 쓴다.
 */
export function checkUrlShape(raw: unknown): URL {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > MAX_URL)
    throw bad(`주소는 ${MAX_URL}자 이하 문자열이어야 해요.`);
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw bad('주소 형식이 아니에요. https://로 시작하는 전체 주소를 주세요.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw bad('http·https 주소만 열 수 있어요(file:, data:, chrome: 등은 안 돼요).');
  if (url.username || url.password) throw bad('주소에 아이디·비밀번호를 넣을 수 없어요.');
  return url;
}

/**
 * 봇 브라우저가 가도 되는 주소인지 본다. http·https(웹소켓은 ws·wss)만, 호스트 판정은 MCP 연결과 같다
 * (connections/address.ts): 사설·루프백·링크 로컬(메타데이터)·Tailscale·내부 이름은 막고,
 * 이름은 DNS로 풀어 모든 주소가 공개여야 한다. 운영자가 허용한 호스트(BROWSER_ALLOW_PRIVATE_HOSTS)는 통과한다.
 */
export class UrlGuard {
  private readonly cache = new Map<string, { to: Promise<string | null>; until: number }>();
  private readonly policy: UrlPolicy;

  constructor(policy: Pick<UrlPolicy, 'allowPrivateHosts' | 'lookup'> = {}) {
    this.policy = { ...policy, allowHttp: true };
  }

  /** browser_open에 받은 주소 검사. 통과하지 못하면 이유를 담은 AppError. 오류에 주소를 넣지 않는다. */
  async check(raw: unknown): Promise<URL> {
    const url = checkUrlShape(raw);
    await checkHost(url.hostname, this.policy);
    return url;
  }

  /** 이 호스트에 연결해도 되면 실제로 연결할 곳(검사한 IP), 막을 곳이면 null. 판정은 호스트마다 잠시 기억한다. */
  target(hostname: string): Promise<string | null> {
    const now = Date.now();
    const hit = this.cache.get(hostname);
    if (hit && hit.until > now) return hit.to;
    if (this.cache.size >= CACHE_MAX) this.cache.clear();
    const to = checkHost(hostname, this.policy).catch(() => null);
    this.cache.set(hostname, { to, until: now + CACHE_MS });
    return to;
  }
}

export type GuardProxy = { port: number; close: () => Promise<void> };

/**
 * 봇 브라우저의 모든 연결이 지나가는 로컬 프록시(127.0.0.1의 빈 포트). 처음 여는 주소뿐 아니라
 * 리다이렉트·하위 요청·웹소켓·서비스 워커 요청도 여기서 UrlGuard로 검사한다.
 * 검사한 IP로 직접 연결하므로 검사 뒤 DNS 답이 바뀌어도(재바인딩) 내부 주소로 가지 않는다.
 * Playwright의 요청 가로채기(route)는 리다이렉트를 보지 못해서 이 방식을 쓴다.
 */
export function startGuardProxy(guard: UrlGuard): Promise<GuardProxy> {
  const tunnels = new Set<net.Socket>();
  const server = http.createServer(async (req, res) => {
    let url: URL;
    try {
      url = new URL(req.url ?? '');
    } catch {
      res.writeHead(400).end();
      return;
    }
    const to = url.protocol === 'http:' ? await guard.target(url.hostname) : null;
    if (!to) {
      res
        .writeHead(403, { 'content-type': 'text/plain; charset=utf-8', [BLOCK_HEADER]: BLOCK_MARK })
        .end(BLOCKED_BODY);
      return;
    }
    const headers: http.OutgoingHttpHeaders = { ...req.headers, connection: 'close' };
    delete headers['proxy-connection'];
    delete headers['proxy-authorization'];
    const up = http.request(
      { host: to, port: url.port || 80, method: req.method, path: url.pathname + url.search, headers },
      (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      },
    );
    up.setTimeout(IDLE_MS, () => up.destroy());
    up.on('error', () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
    req.pipe(up);
  });
  // https·wss는 CONNECT로 터널을 연다. TLS는 브라우저와 사이트 사이에서 그대로 오간다.
  server.on('connect', async (req: http.IncomingMessage, sock: net.Socket, head: Buffer) => {
    sock.on('error', () => sock.destroy());
    tunnels.add(sock);
    sock.on('close', () => tunnels.delete(sock));
    // CONNECT 대상은 host:port다. URL로 읽으면 :80이 지워지므로 포트는 마지막 : 뒤에서 직접 읽는다.
    const target = req.url ?? '';
    const cut = target.lastIndexOf(':');
    const port = Number(target.slice(cut + 1));
    let host = '';
    try {
      host = new URL(`http://${target.slice(0, cut)}`).hostname;
    } catch {}
    const ok = cut > 0 && host && Number.isInteger(port) && port > 0 && port < 65536;
    const to = ok ? await guard.target(host) : null;
    if (!to) {
      sock.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const up = net.connect({ host: to, port }, () => {
      sock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) up.write(head);
      up.pipe(sock);
      sock.pipe(up);
    });
    up.setTimeout(IDLE_MS, () => up.destroy());
    up.on('error', () => sock.destroy());
    up.on('close', () => sock.destroy());
    sock.on('close', () => up.destroy());
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      resolve({
        port,
        close: () =>
          new Promise((done) => {
            server.closeAllConnections();
            for (const s of tunnels) s.destroy();
            server.close(() => done());
          }),
      });
    });
  });
}
