import assert from 'node:assert/strict';
import http from 'node:http';
import type net from 'node:net';
import { test } from 'node:test';
import type { AppError } from '../src/core/errors.ts';
import { startGuardProxy, UrlGuard } from '../src/modules/browser/proxy.ts';

const dns =
  (table: Record<string, string[]>, seen: string[] = []) =>
  async (host: string) => {
    seen.push(host);
    return table[host] ?? Promise.reject(new Error('ENOTFOUND'));
  };

test('주소 막기: http·https 공개 주소만 열고, 스킴·아이디·내부 주소·사설로 풀리는 이름은 거절한다', async () => {
  const guard = new UrlGuard({
    lookup: dns({ 'news.example': ['93.184.216.34'], 'evil.example': ['10.0.0.5'] }),
  });
  assert.equal((await guard.check('https://news.example/a?b=1')).hostname, 'news.example');
  assert.equal((await guard.check('http://news.example/')).protocol, 'http:');
  const bad = [
    'file:///etc/passwd data:text/html,hi chrome://settings javascript:alert(1) ftp://news.example/ not-a-url',
    'https://u:p@news.example/ http://127.0.0.1:8787/health http://169.254.169.254/latest/meta-data',
    'http://100.100.100.100/ http://[::1]/ http://localhost/ http://nas.local/ http://evil.example/ http://no.example/',
  ].flatMap((l) => l.split(' '));
  for (const u of bad) await assert.rejects(guard.check(u), (e: AppError) => e.kind === 'invalid', u);
  // 운영자가 허용한 호스트만 예외(BROWSER_ALLOW_PRIVATE_HOSTS)
  const allowed = new UrlGuard({ allowPrivateHosts: ['127.0.0.1'] });
  assert.equal((await allowed.check('http://127.0.0.1:1/')).hostname, '127.0.0.1');
  await assert.rejects(allowed.check('http://localhost:1/'));
});

test('하위 요청 판정: 호스트마다 연결할 IP를 정하고 잠시 기억한다. 막을 곳은 null', async () => {
  const seen: string[] = [];
  const guard = new UrlGuard({
    lookup: dns({ 'cdn.example': ['93.184.216.34'], 'evil.example': ['127.0.0.1'] }, seen),
  });
  assert.equal(await guard.target('cdn.example'), '93.184.216.34');
  assert.equal(await guard.target('cdn.example'), '93.184.216.34');
  assert.deepEqual(seen, ['cdn.example'], 'DNS는 한 번만');
  for (const h of ['evil.example', '169.254.169.254', '100.64.0.1'])
    assert.equal(await guard.target(h), null, h);
});

/** 요청을 기록하는 로컬 서버 */
async function site(handler: (req: http.IncomingMessage, res: http.ServerResponse, port: number) => void) {
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    hits.push(`${req.headers.host?.split(':')[0]}${req.url}`);
    handler(req, res, port);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as net.AddressInfo).port;
  return { port, hits, close: () => new Promise((r) => server.close(r)) };
}

test('검사 프록시: 허용한 곳만 전달하고, 내부 주소는 http·CONNECT 모두 403', async () => {
  const s = await site((_req, res) => res.end('ok'));
  const proxy = await startGuardProxy(new UrlGuard({ allowPrivateHosts: ['127.0.0.1'] }));
  const ask = (method: string, target: string) =>
    new Promise<number>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: proxy.port, method, path: target });
      req.on('connect', (r, sock) => resolve(sock.destroy() && (r.statusCode ?? 0)));
      req.on('response', (r) => resolve(r.resume() && (r.statusCode ?? 0)));
      req.on('error', reject).end();
    });
  try {
    assert.equal(await ask('GET', `http://127.0.0.1:${s.port}/ok`), 200);
    assert.equal(await ask('GET', `http://localhost:${s.port}/secret`), 403);
    assert.equal(await ask('CONNECT', `127.0.0.1:${s.port}`), 200);
    assert.equal(await ask('CONNECT', `localhost:${s.port}`), 403);
    assert.equal(await ask('CONNECT', '169.254.169.254:80'), 403);
    assert.equal(await ask('CONNECT', '169.254.169.254:443'), 403);
    assert.equal(await ask('CONNECT', `[::1]:${s.port}`), 403);
    assert.equal(await ask('CONNECT', 'no-port'), 403);
    assert.deepEqual(s.hits, ['127.0.0.1/ok'], '막은 요청은 서버에 닿지 않는다');
  } finally {
    await proxy.close();
    await s.close();
  }
});

test('검사 프록시: CONNECT host:80도 호스트 검사를 거친다(포트를 URL로 읽어 지우지 않는다)', async () => {
  const asked: string[] = [];
  const guard = new (class extends UrlGuard {
    override target(host: string) {
      asked.push(host);
      return Promise.resolve(null);
    }
  })();
  const proxy = await startGuardProxy(guard);
  const connect = (target: string) =>
    new Promise<number>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: proxy.port, method: 'CONNECT', path: target });
      req.on('connect', (r, sock) => resolve(sock.destroy() && (r.statusCode ?? 0)));
      req.on('error', reject).end();
    });
  try {
    assert.equal(await connect('example.com:80'), 403);
    assert.equal(await connect('[2001:db8::1]:443'), 403);
    assert.deepEqual(asked, ['example.com', '[2001:db8::1]']);
  } finally {
    await proxy.close();
  }
});
