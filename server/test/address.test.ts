import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkUrl, isInternalName, isPublicAddress } from '../src/modules/connections/address.ts';

test('주소 판정 표: 내부·예약 주소는 거부하고 공개 주소만 허용한다', () => {
  const blocked = [
    ...'127.0.0.1 127.255.255.254 10.1.2.3 172.16.0.1 172.31.255.255 192.168.1.10 0.0.0.0'.split(' '),
    ...'169.254.169.254 100.64.0.1 100.101.102.103 100.127.255.255 224.0.0.1 239.255.255.250'.split(' '),
    ...'255.255.255.255 :: ::1 fc00::1 fd7a:115c:a1e0::1 fe80::1 ff02::1 ::127.0.0.1 not-an-ip'.split(' '),
    ...'::ffff:127.0.0.1 ::ffff:10.0.0.1 ::ffff:7f00:1 ::ffff:100.64.0.1'.split(' '),
  ];
  const allowed = '8.8.8.8 1.1.1.1 172.32.0.1 100.128.0.1 172.15.255.255 2606:4700::1111 ::ffff:8.8.8.8';
  for (const ip of blocked) assert.equal(isPublicAddress(ip), false, ip);
  for (const ip of allowed.split(' ')) assert.equal(isPublicAddress(ip), true, ip);
});

test('내부 이름: localhost·.local·.internal·점 없는 이름', () => {
  const internal = 'localhost a.localhost nas.local metadata.google.internal mate-service router.lan';
  for (const h of internal.split(' ')) assert.equal(isInternalName(h), true, h);
  for (const h of ['api.github.com', 'mcp.notion.com', 'localhost.example.com'])
    assert.equal(isInternalName(h), false, h);
});

const dns =
  (table: Record<string, string[]>) =>
  async (host: string): Promise<string[]> => {
    const a = table[host];
    if (!a) throw new Error('ENOTFOUND');
    return a;
  };

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return (e as { code?: string }).code;
  }
};

test('주소 검사: https·사용자 정보·숫자 표기·내부 이름', async () => {
  const lookup = dns({ 'mcp.example.com': ['93.184.216.34'] });
  const cases: [string, string][] = [
    ['https://mcp.example.com/mcp', 'ok'],
    ['http://mcp.example.com/mcp', 'bad_url'],
    ['ftp://mcp.example.com/', 'bad_url'],
    ['https://user:pw@mcp.example.com/', 'bad_url'],
    ['https://user@mcp.example.com/', 'bad_url'],
    ['not a url', 'bad_url'],
    ['https://nowhere.example.com/', 'bad_url'],
    ['https://localhost/', 'private_address'],
    ['https://localhost./', 'private_address'],
    ['https://127.0.0.1:8787/', 'private_address'],
    ['https://2130706433/', 'private_address'],
    ['https://0x7f.1/', 'private_address'],
    ['https://017700000001/', 'private_address'],
    ['https://[::1]/', 'private_address'],
    ['https://[::ffff:192.168.0.1]/', 'private_address'],
    ['https://100.100.100.100/', 'private_address'],
    ['https://nas.local/', 'private_address'],
    ['https://mate-service/', 'private_address'],
    ['https://8.8.8.8/', 'ok'],
  ];
  for (const [url, want] of cases) assert.equal(await code(checkUrl(url, { lookup })), want, url);
  assert.equal(await code(checkUrl(`https://a.com/${'x'.repeat(2048)}`, { lookup })), 'bad_url');
  assert.equal(await code(checkUrl(42, { lookup })), 'bad_url');
  assert.equal(await code(checkUrl('http://mcp.example.com/', { lookup, allowHttp: true })), 'ok');
});

test('주소 검사: DNS 답 중 하나라도 내부 주소면 거부하고, 허용 목록 호스트만 예외다', async () => {
  const lookup = dns({
    'mixed.example.com': ['93.184.216.34', '10.0.0.5'],
    'v6.example.com': ['2606:4700::1111', 'fd00::1'],
    'rebind.example.com': ['127.0.0.1'],
    'empty.example.com': [],
    'tail.example.com': ['100.88.1.2'],
  });
  for (const host of ['mixed', 'v6', 'rebind', 'empty', 'tail'])
    assert.equal(await code(checkUrl(`https://${host}.example.com/`, { lookup })), 'private_address', host);
  const policy = { lookup, allowPrivateHosts: ['tail.example.com', 'mate-service'] };
  assert.equal(await code(checkUrl('https://tail.example.com/mcp', policy)), 'ok');
  assert.equal(await code(checkUrl('https://mate-service/mcp', policy)), 'ok');
  assert.equal(await code(checkUrl('https://mixed.example.com/', policy)), 'private_address');
  // 오류 메시지에 주소(쿼리의 키 등)를 넣지 않는다.
  await assert.rejects(checkUrl('https://localhost/?key=sk-hidden', { lookup }), (e: Error) => {
    assert.ok(!e.message.includes('sk-hidden'));
    return true;
  });
});
