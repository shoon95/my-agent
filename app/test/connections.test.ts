import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Connection } from '../src/features/connections/api.ts';
import {
  authOf, botConnectionSummary, botConnectionsPatch, botCountText, botsUsing, checkAuth, connectionGrants, connectionLevels,
  connectionLevelsError, emptyConnection, FETCH_TEXT, fetchProblem, hostOf, isFetchProblem, saveError, toggleId, toolCountText, toolName,
  toolOptions, toolTag, validateConnection
} from '../src/features/connections/form.ts';

const conn = (extra: Partial<Connection> = {}): Connection => ({
  id: 3,
  kind: 'mcp_http',
  name: '깃허브',
  url: 'https://mcp.example.com/v1?key=x',
  enabled: true,
  auth: null,
  oauth: null,
  tools: [
    { name: 'list_issues', description: '이슈 목록', readOnlyHint: true },
    { name: 'delete_repo', description: '저장소 지우기', destructiveHint: true },
    { name: 'create.issue', description: '이슈 만들기' },
  ],
  toolsFetchedAt: 1,
  createdAt: 0,
  updatedAt: 0,
  ...extra,
});
const draft = (extra = {}) => ({ ...emptyConnection(), name: ' 깃허브 ', url: ' https://mcp.example.com/v1 ', ...extra });

test('추가 검사: 이름과 https 주소가 필요하고, 다듬은 값을 보낸다', () => {
  assert.deepEqual(validateConnection(draft()), { ok: true, input: { name: '깃허브', url: 'https://mcp.example.com/v1' } });
  const bad = (extra: object) => {
    const v = validateConnection(draft(extra));
    return v.ok ? {} : v.errors;
  };
  assert.deepEqual([bad({ name: '  ' }).name, bad({ name: '가'.repeat(41) }).name], ['이름을 적어 주세요.', '이름은 40자까지예요.']);
  const urls = ['', 'http://mcp.example.com', 'https://', 'https://a b.com', 'https://me:pw@mcp.example.com'].map((url) => bad({ url }).url);
  assert.deepEqual(urls.map((u) => /넣어 주세요|https:\/\/로|주소 형식|토큰 칸/.exec(u ?? '')?.[0]), ['넣어 주세요', 'https://로', '주소 형식', '주소 형식', '토큰 칸']);
});

test('토큰: 켜면 헤더 이름과 ASCII 토큰을 검사하고, 기본 헤더면 header를 빼고 보낸다', () => {
  const v = validateConnection(draft({ useToken: true, token: ' ghp_abc ' }));
  assert.deepEqual(v.ok && v.input.auth, { token: 'ghp_abc' });
  assert.deepEqual(authOf(' X-API-Key ', 'k'), { header: 'X-API-Key', token: 'k' });
  assert.deepEqual(checkAuth('Authorization', ''), { token: '토큰을 넣어 주세요.' });
  assert.deepEqual(['한글토큰', 'a'.repeat(4097)].map((t) => !!checkAuth('Authorization', t).token), [true, true]);
  assert.deepEqual(['', 'My Header', 'X-API-Key'].map((h) => !!checkAuth(h, 'k').header), [true, true, false]);
  // 토큰을 끄면 남아 있는 토큰 칸은 검사하지도 보내지도 않는다.
  const off = validateConnection(draft({ useToken: false, token: '한글' }));
  assert.ok(off.ok && off.input.auth === undefined);
});

test('주소는 호스트만 보이고, 경로·쿼리·아이디는 보이지 않는다', () => {
  const hosts = ['https://MCP.Example.com:8443/v1?key=secret', 'https://u:p@host.io/x', 'https://[::1]/x', 'not a url'].map(hostOf);
  assert.deepEqual(hosts, ['mcp.example.com', 'host.io', '[::1]', '']);
});

test('서버 오류는 알맞은 칸과 사람 말로 바뀐다', () => {
  assert.match(saveError('private_address', '내부망').field + saveError('private_address', '내부망').text, /^url.*localhost/);
  assert.deepEqual(saveError('bad_url', 'https 주소만 쓸 수 있어요.'), { field: 'url', text: 'https 주소만 쓸 수 있어요.' });
  const fields = [['bad_connection', 'auth.header는…'], ['bad_connection', 'auth.token은…'], ['bad_connection', '이름은 1~40자예요.'], ['secrets_unavailable', '운영자가…']];
  assert.deepEqual(fields.map(([c, m]) => saveError(c, m).field), ['header', 'token', 'name', 'token']);
  assert.deepEqual(saveError('too_many_connections', '연결은 20개까지'), { field: null, text: '연결은 20개까지' });
});

test('도구 목록을 받지 못한 까닭: 401·403은 인증, 그 밖은 코드대로', () => {
  const st = (n: number) => fetchProblem('mcp_status', `MCP 서버가 ${n} 오류로 답했어요.`);
  assert.deepEqual([st(401), st(403), st(500)], ['auth', 'auth', 'status']);
  const codes = ['mcp_unreachable', 'mcp_timeout', 'mcp_error', 'private_address', 'constructor', '뭔가'];
  assert.deepEqual(codes.map((c) => fetchProblem(c, '')), ['unreachable', 'timeout', 'reply', 'blocked', 'other', 'other']);
  // 주소(?added=)로 넘겨받은 값은 아는 까닭만 믿는다.
  assert.ok(isFetchProblem('auth') && !isFetchProblem('ok') && !isFetchProblem('constructor'));
  assert.match(FETCH_TEXT.auth, /로그인.*토큰/);
});

test('요약 문구: 도구 수, 쓰는 봇 수, 허브의 연결 수', () => {
  assert.deepEqual([toolCountText(conn()), toolCountText(conn({ tools: null }))], ['도구 3개', '도구 목록 없음']);
  const bots = [{ connectionIds: [3, 5] }, { connectionIds: [5] }, { connectionIds: [] }];
  assert.equal(botsUsing(bots, 3), 1);
  assert.equal(botCountText(botsUsing(bots, 5)), '봇 2개');
  assert.equal(botCountText(0), '쓰는 봇 없음');
  assert.deepEqual([botConnectionSummary([3, 5]), botConnectionSummary([])], ['2개', '없음']);
});

test('봇 고르기: 켜면 id 순으로 더하고 끄면 빼며, 이미 그 상태면 그대로다', () => {
  assert.deepEqual([toggleId([5, 1], 3, true), toggleId([1, 3], 3, true), toggleId([1, 3], 3, false), toggleId([1], 3, false)], [[1, 3, 5], [1, 3], [1], [1]]);
});

test('연결 도구 이름과 단계 규칙은 서버와 같다: 읽기 전용은 바로까지, 지우기는 내 승인만, 나머지는 확인 후까지', () => {
  assert.equal(toolName(3, 'create.issue'), 'mcp__c3__create_issue');
  const o = Object.fromEntries(toolOptions(conn()).map((x) => [x.label, x]));
  assert.deepEqual([o.list_issues.default, o.list_issues.floor], ['review', 'always']);
  assert.deepEqual([o.delete_repo.default, o.delete_repo.floor], ['ask', 'ask']);
  assert.deepEqual([o['create.issue'].default, o['create.issue'].floor], ['ask', 'review']);
  assert.equal(toolTag({ name: 'x', description: '', readOnlyHint: true, destructiveHint: true }), '지울 수 있음');
  assert.equal(toolTag({ name: 'x', description: '' }), null);
});

test('봇의 연결 도구 단계: 적지 않으면 기본, 하한보다 느슨하게 적힌 것은 하한으로 올리고, 느슨하게 고르면 막는다', () => {
  const l = connectionLevels([{ name: 'mcp__c3__delete_repo', level: 'always' }, { name: 'mcp__c3__list_issues', level: 'block' }], [conn()]);
  assert.deepEqual(l, { mcp__c3__list_issues: 'block', mcp__c3__delete_repo: 'ask', mcp__c3__create_issue: 'ask' });
  assert.equal(connectionLevelsError(l, [conn()]), null);
  assert.equal(connectionLevelsError({ ...l, mcp__c3__create_issue: 'always' }, [conn()]), "'create.issue' 도구는 '확인 후'보다 느슨하게 둘 수 없어요.");
});

test('보낼 도구 목록: 기본 도구와 목록에 없는 연결 도구는 그대로, 연결 도구는 기본과 다른 것만', () => {
  const base = [
    { name: 'WebSearch', level: 'always' as const },
    { name: 'mcp__c9__gone', level: 'review' as const },
    { name: 'mcp__c3__list_issues', level: 'review' as const },
  ];
  const l = { ...connectionLevels(base, [conn()]), mcp__c3__list_issues: 'always' as const };
  assert.deepEqual(connectionGrants(l, base, [conn()]), [
    { name: 'WebSearch', level: 'always' },
    { name: 'mcp__c9__gone', level: 'review' },
    { name: 'mcp__c3__list_issues', level: 'always' },
  ]);
});

test('봇 연결 저장은 바뀐 것만 보낸다: 고른 연결, 도구 단계, 둘 다 없으면 빈 객체', () => {
  const bot = { tools: [{ name: 'WebSearch', level: 'always' as const }, { name: 'mcp__c3__list_issues', level: 'review' as const }], connectionIds: [3] };
  const same = connectionLevels(bot.tools, [conn()]);
  // 기본과 같은 단계를 적어 둔 것은 바뀐 것이 아니다.
  assert.deepEqual(botConnectionsPatch(bot, [conn()], [3], same), {});
  assert.deepEqual(botConnectionsPatch(bot, [conn()], [3, 7], same), { connectionIds: [3, 7] });
  const p = botConnectionsPatch(bot, [conn()], [3], { ...same, mcp__c3__delete_repo: 'block' });
  assert.deepEqual(p, { tools: [{ name: 'WebSearch', level: 'always' }, { name: 'mcp__c3__delete_repo', level: 'block' }] });
});
