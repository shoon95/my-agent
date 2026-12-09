import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  checkToken,
  githubValue, cleanToken, isGithubRepo, PR_BOT_ID, prDigestError, prDigestNotice, prDigestSetup, stepTag, TOKEN_MAX, tokenError, tokenStatus
} from '../src/features/github/form.ts';

const info = (set: boolean, hint: string | null = null) => ({ token: { set, hint } });
const FAKE = 'github_pat_fake0000000000000000';

test('토큰 검사: 비거나 안에 공백이 있거나 255자를 넘으면 거절하고, 앞뒤 공백·줄바꿈은 뗀다', () => {
  assert.equal(checkToken(FAKE), null);
  assert.equal(checkToken(`  ${FAKE}\n`), null);
  assert.equal(cleanToken(`  ${FAKE}\n`), FAKE);
  assert.equal(checkToken('   '), '토큰을 넣어 주세요.');
  assert.match(checkToken('github_pat_a b') ?? '', /공백이나 줄바꿈/);
  assert.equal(checkToken('a'.repeat(TOKEN_MAX)), null);
  assert.equal(checkToken('a'.repeat(TOKEN_MAX + 1)), 'GitHub 토큰은 255자까지예요.');
});

test('토큰 상태: 값 없이 넣었는지와 끝 4자만 말한다', () => {
  assert.equal(tokenStatus(info(false)), '넣은 토큰이 없어요. 공개 저장소만 읽어요.');
  assert.equal(tokenStatus(info(true, 'ab12')), '토큰을 넣어 뒀어요 (끝 ab12).');
  assert.equal(tokenStatus(info(true)), '토큰을 넣어 뒀어요.');
});

test('토큰 저장 오류: bad_token과 secrets_unavailable은 칸 아래, 나머지는 칸 밖', () => {
  assert.deepEqual(tokenError('bad_token', '토큰은 공백 없는 255자 이하 글이에요.'), { field: 'token', text: '토큰은 공백 없는 255자 이하 글이에요.' });
  assert.equal(tokenError('secrets_unavailable', 'x').field, 'token');
  assert.match(tokenError('secrets_unavailable', 'x').text, /SECRETS_KEY/);
  assert.deepEqual(tokenError('offline', '서버에 연결하지 못했어요.'), { field: null, text: '서버에 연결하지 못했어요.' });
});

test('GitHub 저장소 주소: 서버 parseRepo와 같은 모양만 받는다', () => {
  for (const ok of ['https://github.com/me/demo.git', 'https://github.com/me/demo', 'git@github.com:me/demo.git', 'ssh://git@github.com:22/me/demo.git', ' https://x@github.com/me/demo/ '])
    assert.equal(isGithubRepo(ok), true, ok);
  for (const no of ['https://gitlab.com/me/demo.git', 'http://github.com/me/demo', 'https://github.com/me', 'https://github.com/me/..', 'git@github.com:-me/demo.git'])
    assert.equal(isGithubRepo(no), false, no);
});

test('만들기 전 할 일: GitHub 프로젝트가 없으면 막고, 토큰은 알리기만 한다', () => {
  const gitlab = [{ repo: 'https://gitlab.com/me/a.git' }];
  const none = prDigestSetup({ info: info(false), projects: gitlab, bots: [] });
  assert.equal(none.ready, false);
  assert.equal(none.exists, false);
  assert.deepEqual(none.steps.map((s) => [s.key, s.done, s.required]), [['project', false, true], ['token', false, false]]);
  assert.match(none.steps[0].text, /개발 화면에서/);
  assert.match(none.steps[1].text, /공개 저장소만/);

  const noToken = prDigestSetup({ info: info(false), projects: [...gitlab, { repo: 'git@github.com:me/a.git' }, { repo: 'https://github.com/me/b' }], bots: [{ id: 'assistant' }] });
  assert.equal(noToken.ready, true);
  assert.equal(noToken.steps[0].text, 'GitHub 저장소를 쓰는 프로젝트를 2개 등록했어요(저장소 2개).');
  // 같은 저장소는 한 번 센다. 저장소가 상한보다 많으면 한 번에 보는 수를 알린다.
  const same = prDigestSetup({ info: info(false), projects: [{ repo: 'git@github.com:me/a.git' }, { repo: 'https://github.com/Me/A' }], bots: [] });
  assert.equal(same.steps[0].text, 'GitHub 저장소를 쓰는 프로젝트를 2개 등록했어요(저장소 1개).');
  const six = prDigestSetup({ info: info(false), projects: [1, 2, 3, 4, 5, 6].map((i) => ({ repo: `https://github.com/me/r${i}` })), bots: [] });
  assert.match(six.steps[0].text, /저장소 6개\)\. 저장소를 정하지 않고 물으면 한 번에 5개까지 봐요/);

  const all = prDigestSetup({ info: info(true, 'ab12'), projects: [{ repo: 'https://github.com/me/b' }], bots: [] });
  assert.deepEqual(all.steps.map((s) => s.done), [true, true]);
});

test('이미 있는 PR 정리 봇: 만들기를 막고 그 봇으로 간다', () => {
  const s = prDigestSetup({ info: info(true), projects: [{ repo: 'https://github.com/me/b' }], bots: [{ id: PR_BOT_ID }] });
  assert.equal(s.exists, true);
  assert.equal(s.ready, false);
});

test('할 일 표시: 됨은 강조색, 꼭 필요한데 안 한 것은 빨강, 고를 수 있는 것은 흐리게', () => {
  const step = { key: 'project' as const, title: 't', text: 'x' };
  assert.deepEqual(stepTag({ ...step, done: true, required: true }), { label: '됨', tone: 'accent' });
  assert.deepEqual(stepTag({ ...step, done: false, required: true }), { label: '필요', tone: 'danger' });
  assert.deepEqual(stepTag({ ...step, done: false, required: false }), { label: '선택', tone: 'muted' });
});

test('만들기 오류: 409 exists는 이미 있음, 루틴 상한은 고치는 법을 붙이고, 나머지는 서버 말 그대로', () => {
  assert.deepEqual(prDigestError('exists', 'PR 정리 봇이 이미 있어요.'), { exists: true, text: 'PR 정리 봇이 이미 있어요.' });
  const limit = prDigestError('too_many_routines', '봇 하나에 루틴은 20개까지예요.');
  assert.equal(limit.exists, false);
  assert.match(limit.text, /^봇 하나에 루틴은 20개까지예요\. 쓰지 않는 예약을 지운 뒤/);
  assert.deepEqual(prDigestError('offline', '서버에 연결하지 못했어요.'), { exists: false, text: '서버에 연결하지 못했어요.' });
});

test('만든 뒤 안내: 웹훅 예약을 만들었는지에 따라 다르게 말한다', () => {
  assert.match(prDigestNotice(false), /아침 예약은 꺼 둔 채로 두었으니 예약에서 켜 주세요/);
  assert.match(prDigestNotice(false), /PR 웹훅 예약은 GitHub 저장소에 웹훅 주소와 서명 비밀을 등록해야 동작해요/);
  assert.match(prDigestNotice(true), /PR 웹훅 예약은 만들지 않았어요/);
});

test('연결 목록의 GitHub 줄: 읽는 중엔 빈칸, 실패하고 값이 없으면 불러오지 못했다고, 값이 있으면 실패해도 예전 값', () => {
  const info = { token: { set: true, hint: 'abcd' } } as never;
  assert.equal(githubValue(undefined, false), '');
  assert.equal(githubValue(null, true), '불러오지 못했어요');
  assert.equal(githubValue(info, true), '읽기 토큰 넣음');
});
