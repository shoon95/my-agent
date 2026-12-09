import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Connection, McpTool } from '../src/features/connections/api.ts';
import { hostOf, toolTag } from '../src/features/connections/form.ts';
import {
  connectionView, GOOGLE_SERVICES, GOOGLE_UNAVAILABLE_TEXT, googleErrorText, googleStatus, missingAccess, missingServices, missingText, rowView, toolTagFor
} from '../src/features/connections/google.ts';
import { oauthErrorText, oauthView } from '../src/features/connections/oauth.ts';

const TOOLS: McpTool[] = [
  { name: 'calendar_list_events', description: '기간 안의 일정 목록을 봐요', readOnlyHint: true },
  { name: 'calendar_create_event', description: '새 일정을 만들어요', destructiveHint: true },
];
const conn = (extra: Partial<Connection> = {}): Connection => ({
  id: 5, kind: 'google', name: 'Google', url: 'https://www.googleapis.com/calendar/v3', enabled: true, auth: null, oauth: null,
  tools: TOOLS, toolsFetchedAt: null, createdAt: 0, updatedAt: 0, ...extra,
});
const mcp = (extra: Partial<Connection> = {}) => conn({ kind: 'mcp_http', name: '깃허브', url: 'https://mcp.example.com/v1?key=x', ...extra });
const ok = { status: 'connected' as const, expiresAt: 1, account: 'me@example.com' };
const reauth = { ...ok, status: 'reauth_required' as const };

test('Google 오류: google_unavailable은 운영자 설정 안내(설정 이름 없이), 그 밖은 로그인 오류 문구를 그대로', () => {
  assert.equal(googleErrorText('google_unavailable', '서버 문구'), GOOGLE_UNAVAILABLE_TEXT);
  assert.ok(/운영자/.test(GOOGLE_UNAVAILABLE_TEXT) && !/GOOGLE_|CLIENT/.test(GOOGLE_UNAVAILABLE_TEXT));
  assert.equal(googleErrorText('public_url_missing', 'x'), oauthErrorText('public_url_missing', 'x'));
  assert.equal(googleErrorText('too_many_connections', '연결이 너무 많아요'), '연결이 너무 많아요');
});

test('Google 상태: 로그인 전, 연결됨, 다시 로그인 필요(서버 상태나 도구 호출의 reauth)', () => {
  assert.equal(googleStatus(conn()), 'none');
  assert.equal(googleStatus(conn({ oauth: ok })), 'connected');
  assert.equal(googleStatus(conn({ oauth: reauth })), 'reauth');
  assert.equal(googleStatus(conn({ oauth: ok }), 'reauth'), 'reauth');
});

test('목록 줄: Google은 계정 이메일과 로그인 상태, MCP는 예전처럼 호스트와 다시 로그인 필요', () => {
  assert.deepEqual(rowView(conn({ oauth: ok })), { subtitle: 'me@example.com', tag: null });
  assert.deepEqual(rowView(conn()), { subtitle: 'Google 계정', tag: { label: '로그인 필요', strong: true } });
  assert.deepEqual(rowView(conn({ oauth: reauth })), { subtitle: 'me@example.com', tag: { label: '다시 로그인 필요', strong: true } });
  // 주소(googleapis)는 사용자가 넣은 주소가 아니라 보이지 않는다
  assert.ok(!rowView(conn()).subtitle.includes('googleapis'));
  const m = mcp();
  assert.deepEqual(rowView(m), { subtitle: hostOf(m.url), tag: null });
  assert.deepEqual(rowView(mcp({ oauth: reauth })).tag, { label: '다시 로그인 필요', strong: true });
});

test('예전 서버: oauth에 account·scopes가 없어도 읽고, 있으면 쓴다', () => {
  const old = conn({ oauth: { status: 'connected', expiresAt: null } });
  assert.deepEqual(rowView(old), { subtitle: 'Google 계정', tag: null });
  assert.equal(connectionView(old, null).status, '연결됨');
  const later = conn({ oauth: { ...ok, scopes: ['https://www.googleapis.com/auth/calendar'] } });
  assert.equal(rowView(later).subtitle, 'me@example.com');
  assert.deepEqual(rowView(conn({ oauth: { ...ok, account: null, scopes: null } })).subtitle, 'Google 계정');
});

test('Google 연결 화면: 토큰·다시 받기 없이, 로그인 전·다시 로그인 필요면 로그인 버튼을 앞에', () => {
  const none = connectionView(conn(), null);
  assert.deepEqual([none.status, none.login, none.loginPrimary, none.disconnect, none.token, none.refresh, none.google], ['로그인 전', 'Google 계정으로 로그인', true, false, false, false, true]);
  const on = connectionView(conn({ oauth: ok }), null);
  assert.deepEqual([on.status, on.login, on.loginPrimary, on.disconnect, on.token, on.refresh], ['연결됨', '다시 로그인', false, true, false, false]);
  const re = connectionView(conn({ oauth: reauth }), null);
  assert.deepEqual([re.status, re.login, re.loginPrimary, re.disconnect, re.token], ['다시 로그인 필요', '다시 로그인', true, true, false]);
  assert.ok([none, on, re].every((v) => v.authText && /Google/.test(v.loginHint)));
});

test('MCP 연결 화면 규칙은 예전 그대로(oauthView), 주소 줄·다시 받기를 보이고 Google 설명은 없다', () => {
  for (const [c, p] of [[mcp(), null], [mcp(), 'auth'], [mcp({ oauth: ok }), null], [mcp({ oauth: reauth }), null], [mcp({ oauth: ok }), 'reauth']] as const) {
    const v = connectionView(c, p);
    const { google, refresh, authText, loginHint, missing, ...rest } = v;
    assert.deepEqual(rest, oauthView(c, p));
    assert.deepEqual([google, refresh, authText, missing], [false, true, null, null]);
    assert.equal(loginHint, '열린 창에서 서비스에 로그인해 주세요. 끝나면 이 화면으로 돌아와요.');
  }
});

test('도구 표시: Google은 읽기 전용·승인 필요, MCP는 예전처럼 읽기 전용·지울 수 있음', () => {
  assert.deepEqual(TOOLS.map((t) => toolTagFor('google', t)), [{ label: '읽기 전용', strong: false }, { label: '승인 필요', strong: false }]);
  const plain: McpTool = { name: 'x', description: '' };
  for (const t of [...TOOLS, plain]) {
    const label = toolTag(t);
    assert.deepEqual(toolTagFor('mcp_http', t), label ? { label, strong: t.destructiveHint === true } : null);
  }
  assert.equal(toolTagFor('mcp_http', TOOLS[1])?.label, '지울 수 있음');
});

// 서버가 지금 요청하는 범위(any의 첫 값)를 모두 허락한 연결
const ALL = [...new Set(GOOGLE_SERVICES.flatMap((s) => s.scopes.map((x) => `https://www.googleapis.com/auth/${x.any[0]}`)))];
const granted = (...drop: string[]) => conn({ oauth: { ...ok, scopes: ['openid', ...ALL.filter((x) => !drop.some((d) => x.endsWith(d)))] } });

test('빠진 권한: 동의 화면에서 뺀 서비스만 알리고, 범위를 모르면(예전 서버·예전 연결) 알리지 않는다', () => {
  assert.deepEqual(missingServices(granted()), []);
  assert.deepEqual(missingServices(granted('gmail.compose')), ['메일']);
  assert.deepEqual(missingServices(granted('calendar.events', 'drive')), ['캘린더', '드라이브']);
  // 드라이브 고치기·지우기가 생기기 전에 연결해 읽기·새 파일 범위만 허락한 연결
  const oldDrive = ['https://www.googleapis.com/auth/drive.readonly', 'https://www.googleapis.com/auth/drive.file'];
  const old = conn({ oauth: { ...ok, scopes: ['openid', ...ALL.filter((x) => !x.endsWith('/drive')), ...oldDrive] } });
  assert.deepEqual(missingServices(old), ['드라이브']);
  // 예전 범위로도 찾기·읽기·올리기는 하니 드라이브를 아예 못 쓴다고 하지 않고, 고치기·휴지통만 못 한다고 알린다.
  assert.deepEqual(missingAccess(old), [{ label: '드라이브', all: false, cannot: ['파일 고치기·휴지통으로 옮기기'] }]);
  const v = connectionView(old, null);
  assert.equal(v.missing, '드라이브는 쓸 수 있지만 파일 고치기·휴지통으로 옮기기는 못 해요. 이것까지 쓰려면 다시 로그인해 권한을 허락해 주세요.');
  assert.deepEqual([v.status, v.login, v.loginPrimary], ['권한 일부', '다시 로그인', false]);
  // 읽기 범위만 있으면 올리기도 못 한다.
  const readOnly = conn({ oauth: { ...ok, scopes: ['openid', ...ALL.filter((x) => !x.endsWith('/drive')), oldDrive[0]] } });
  assert.deepEqual(missingAccess(readOnly)[0]?.cannot, ['파일 올리기', '파일 고치기·휴지통으로 옮기기']);
  // Gmail·드라이브가 생기기 전에 연결해 캘린더만 허락한 연결
  assert.deepEqual(missingServices(conn({ oauth: { ...ok, scopes: ['openid', 'https://www.googleapis.com/auth/calendar.events'] } })), ['메일', '드라이브']);
  assert.deepEqual(missingServices(conn({ oauth: ok })), []);
  assert.deepEqual(missingServices(conn({ oauth: { ...ok, scopes: null } })), []);
  assert.deepEqual(missingServices(mcp({ oauth: { ...ok, scopes: [] } })), []);
  assert.equal(missingText([]), null);
  assert.equal(
    missingText(missingAccess(granted('gmail.readonly', 'gmail.compose', 'drive'))),
    '메일·드라이브 권한이 없어서 봇이 쓰지 못해요. 이것까지 쓰려면 다시 로그인해 권한을 허락해 주세요.',
  );
});

test('빠진 권한: 서비스의 권한 일부만 빠지면 그 서비스는 쓸 수 있고 못 하는 일만 알린다', () => {
  // 메일 읽기는 허락하고 초안·보내기만 뺐다.
  assert.deepEqual(missingAccess(granted('gmail.compose')), [{ label: '메일', all: false, cannot: ['초안 쓰기·보내기'] }]);
  assert.equal(
    missingText(missingAccess(granted('gmail.compose'))),
    '메일은 쓸 수 있지만 초안 쓰기·보내기는 못 해요. 이것까지 쓰려면 다시 로그인해 권한을 허락해 주세요.',
  );
  // 아예 못 쓰는 서비스와 일부만 빠진 서비스가 함께 있으면 둘 다 알린다.
  assert.equal(
    missingText(missingAccess(granted('calendar.events', 'gmail.readonly'))),
    '캘린더 권한이 없어서 봇이 쓰지 못해요. 메일은 쓸 수 있지만 메일 찾기·읽기는 못 해요. 이것까지 쓰려면 다시 로그인해 권한을 허락해 주세요.',
  );
});

test('빠진 권한 화면: 목록은 "권한 일부", 연결 화면은 안내와 함께 다시 로그인 버튼을 앞에(다시 로그인 필요가 먼저)', () => {
  assert.deepEqual(rowView(granted('drive')).tag, { label: '권한 일부', strong: false });
  assert.equal(rowView(granted()).tag, null);
  const v = connectionView(granted('gmail.readonly', 'gmail.compose'), null);
  assert.deepEqual([v.status, v.login, v.loginPrimary, v.disconnect], ['권한 일부', '다시 로그인', true, true]);
  assert.match(v.missing ?? '', /^메일 권한이 없어서/);
  // 일부 기능만 빠졌으면 안내와 다시 로그인 버튼은 두되 버튼을 앞에 두지 않는다.
  const some = connectionView(granted('gmail.compose'), null);
  assert.deepEqual([some.status, some.login, some.loginPrimary], ['권한 일부', '다시 로그인', false]);
  assert.match(some.missing ?? '', /^메일은 쓸 수 있지만 초안 쓰기·보내기는 못 해요/);
  assert.equal(connectionView(granted(), null).missing, null);
  const re = conn({ oauth: { ...reauth, scopes: ['openid'] } });
  assert.deepEqual([rowView(re).tag?.label, connectionView(re, null).missing], ['다시 로그인 필요', null]);
  assert.equal(connectionView(mcp(), null).missing, null);
});
