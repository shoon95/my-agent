import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Job, JobAttempt, Project, Worker } from '../src/features/dev/api.ts';
import {
  attemptText, checkName, checkRepo, isActive, jobView, knownWorkers, lastSignal, projectDraft, projectWorkersText, safeLink, saveError,
  setWorkerOnline, shortSha, toggleWorker, upsertJob, validateProject, workerConfig, workerInfoText
} from '../src/features/dev/form.ts';

const NOW = new Date(2026, 11, 8, 15, 30).getTime();
const AT = new Date(2026, 11, 8, 15, 5).getTime();
const worker = (extra: Partial<Worker> = {}): Worker => ({ id: 1, name: '맥미니', online: true, lastSeenAt: AT, connectedAt: AT, info: null, ...extra });
const job = (extra: Partial<Job> = {}): Job => ({
  id: 7, projectId: 2, botId: 'developer', title: '로그인 고치기', instruction: '고쳐 줘', status: 'queued', branch: 'agent/job-7',
  workerId: null, offeredAt: null, acceptedAt: null, takeovers: 0, progressAt: null, note: null, sha: null, summary: null, prUrl: null,
  error: null, createdAt: AT, updatedAt: AT, ...extra,
});
const names = (id: number) => (id === 1 ? '맥미니' : id === 2 ? '맥북' : '?');

test('이름: 비면 무엇의 이름인지 말하고, 40자(코드 포인트)까지 받는다', () => {
  assert.equal(checkName('  ', '컴퓨터'), '컴퓨터 이름을 적어 주세요.');
  assert.equal(checkName('가'.repeat(40), '프로젝트'), null);
  assert.equal(checkName('가'.repeat(41), '프로젝트'), '이름은 40자까지예요.');
});

test('저장소 주소: https·git@·ssh://만 받고 http와 공백은 사람 말로 거절한다', () => {
  assert.equal(checkRepo('https://example.invalid/demo.git'), null);
  assert.equal(checkRepo('git@github.com:me/demo.git'), null);
  assert.equal(checkRepo('ssh://git@host/me/demo.git'), null);
  assert.equal(checkRepo(''), '저장소 주소를 넣어 주세요.');
  assert.match(checkRepo('http://example.com/a.git') ?? '', /http 주소는 쓸 수 없어요/);
  assert.match(checkRepo('github.com/me/demo') ?? '', /형식이 아니에요/);
  assert.match(checkRepo('https://a b') ?? '', /형식이 아니에요/);
  assert.match(checkRepo(`https://${'a'.repeat(300)}`) ?? '', /300자까지/);
});

test('프로젝트 검사: 칸별 오류, 맞으면 다듬은 값과 정렬한 컴퓨터 id', () => {
  const bad = validateProject({ name: '', repo: 'nope', rules: 'x'.repeat(4001), workerIds: [] });
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.deepEqual(Object.keys(bad.errors).sort(), ['name', 'repo', 'rules']);
  const ok = validateProject({ name: ' 데모 ', repo: ' https://example.invalid/demo.git ', rules: ' 테스트 먼저 ', workerIds: [3, 1, 3] });
  assert.deepEqual(ok, { ok: true, input: { name: '데모', repo: 'https://example.invalid/demo.git', rules: '테스트 먼저', workerIds: [1, 3] } });
  const p: Project = { id: 1, name: 'a', repo: 'git@x:y', rules: '', workerIds: [2], createdAt: 0, updatedAt: 0 };
  assert.deepEqual(projectDraft(p), { name: 'a', repo: 'git@x:y', rules: '', workerIds: [2] });
  assert.deepEqual(projectDraft(), { name: '', repo: '', rules: '', workerIds: [] });
});

test('저장 실패 코드를 칸으로 보낸다', () => {
  assert.deepEqual(saveError('name_taken', '같은 이름의 프로젝트가 있어요: a'), { field: 'name', text: '같은 이름의 프로젝트가 있어요: a' });
  assert.equal(saveError('bad_repo', 'x').field, 'repo');
  assert.equal(saveError('unknown_worker', 'x').field, 'workers');
  assert.deepEqual(saveError('project_limit', '30개까지'), { field: null, text: '30개까지' });
});

test('컴퓨터 고르기, 켜짐 요약, 마지막 신호, 정보', () => {
  assert.deepEqual(toggleWorker([3], 1, true), [1, 3]);
  assert.deepEqual(toggleWorker([1, 3], 1, false), [3]);
  const p: Project = { id: 1, name: 'a', repo: 'git@x:y', rules: '', workerIds: [1, 2], createdAt: 0, updatedAt: 0 };
  assert.equal(projectWorkersText(p, [worker(), worker({ id: 2, online: false })]), '컴퓨터 2대 · 켜짐 1대');
  assert.equal(projectWorkersText({ ...p, workerIds: [] }, [worker()]), '맡을 컴퓨터 없음');
  assert.equal(lastSignal(worker(), NOW), '마지막 신호 오후 3:05');
  assert.equal(lastSignal(worker({ lastSeenAt: null }), NOW), '아직 연결한 적 없어요');
  assert.equal(workerInfoText({ os: 'darwin-25.6.0', arch: 'arm64', hostname: 'h', version: '0.1.0' }), 'darwin-25.6.0 · arm64 · 작업자 0.1.0');
  assert.equal(workerInfoText({ os: 1 }), null);
  assert.equal(workerInfoText(null), null);
});

test('작업 상태 표시: 대기·보냄·진행·이어받음·끝남·실패·취소', () => {
  const v = (extra: Partial<Job>) => jobView(job(extra), names);
  assert.deepEqual(v({}), { label: '대기', tone: 'muted', detail: '맡을 컴퓨터가 켜지면 시작해요.' });
  assert.equal(v({ workerId: 1 }).detail, '맥미니에 보냈어요. 받기를 기다려요.');
  assert.deepEqual(v({ status: 'running', workerId: 1, acceptedAt: AT }), { label: '진행 중', tone: 'accent', detail: '맥미니에서 하고 있어요.' });
  assert.equal(v({ acceptedAt: AT, takeovers: 1 }).label, '이어받음');
  assert.equal(v({ status: 'running', workerId: 2, acceptedAt: AT, takeovers: 1 }).detail, '맥북에서 이어서 하고 있어요(이어받기 1번).');
  assert.deepEqual(v({ status: 'done', prUrl: 'https://x/pr/1' }), { label: '끝남', tone: 'muted', detail: 'PR을 만들었어요.' });
  assert.deepEqual(v({ status: 'failed', error: '저장소를 받지 못했어요' }), { label: '실패', tone: 'danger', detail: '저장소를 받지 못했어요' });
  assert.equal(v({ status: 'cancelled' }).label, '취소');
  assert.equal(isActive({ status: 'running' }), true);
  assert.equal(isActive({ status: 'failed' }), false);
});

test('시도 기록 한 줄과 커밋 id', () => {
  const a = (extra: Partial<JobAttempt>): JobAttempt => ({ id: 1, workerId: 1, offeredAt: AT, acceptedAt: null, endedAt: null, endReason: null, ...extra });
  assert.equal(attemptText(a({}), names, NOW), '맥미니 · 오후 3:05 보냄 · 받기를 기다림');
  assert.equal(attemptText(a({ acceptedAt: AT }), names, NOW), '맥미니 · 오후 3:05 보냄 · 받음 · 하는 중');
  assert.equal(attemptText(a({ acceptedAt: AT, endedAt: NOW, endReason: 'offline' }), names, NOW), '맥미니 · 오후 3:05 보냄 · 받음 · 컴퓨터 꺼짐');
  assert.equal(attemptText(a({ workerId: null, endedAt: NOW, endReason: 'no_accept' }), names, NOW), '지운 컴퓨터 · 오후 3:05 보냄 · 받지 않음(시간 초과)');
  assert.equal(shortSha('0123456789abcdef'), '0123456');
});

test('이벤트 반영: 작업은 바꾸거나 넣고(최근 순, 결과 메시지는 뺀다), 켜짐은 그 컴퓨터만 바꾼다', () => {
  const list = [job({ id: 9 }), job({ id: 7 })];
  const next = upsertJob(list, { ...job({ id: 7, status: 'running' }), message: { id: 1 } } as Job);
  assert.deepEqual(next.map((j) => [j.id, j.status]), [[9, 'queued'], [7, 'running']]);
  assert.equal('message' in next[1], false);
  assert.deepEqual(upsertJob(list, job({ id: 10 })).map((j) => j.id), [10, 9, 7]);
  const ws = setWorkerOnline([worker({ online: false }), worker({ id: 2, online: false, lastSeenAt: null })], { id: 1, online: true }, NOW);
  assert.deepEqual(ws.map((w) => [w.online, w.lastSeenAt]), [[true, NOW], [false, null]]);
  assert.equal(setWorkerOnline([worker()], { id: 1, online: false }, NOW)[0].lastSeenAt, AT);
});

test('설정 파일 안내에는 토큰 자리만 두고 실제 토큰은 넣지 않는다', () => {
  assert.equal(workerConfig('https://brain.example'), '{ "url": "https://brain.example", "token": "복사한 토큰" }');
});

test('PR 주소: https 주소만 열 수 있고 다른 scheme·잘못된 주소는 버튼을 숨긴다', () => {
  assert.equal(safeLink('https://github.com/me/repo/pull/3'), 'https://github.com/me/repo/pull/3');
  assert.equal(safeLink(null), null);
  assert.equal(safeLink(''), null);
  assert.equal(safeLink('javascript:alert(1)'), null);
  assert.equal(safeLink('intent://scan/#Intent;scheme=zxing;end'), null);
  assert.equal(safeLink('http://github.com/me/repo/pull/3'), null);
  assert.equal(safeLink('tel:0101234'), null);
  assert.equal(safeLink('github.com/me/repo/pull/3'), null);
});

test('맡을 컴퓨터: 다른 기기에서 지운 컴퓨터는 고른 목록에서 빠진다', () => {
  const ws = [worker({ id: 1 }), worker({ id: 3, name: '맥북' })];
  assert.deepEqual(knownWorkers([1, 2, 3], ws), [1, 3]);
  assert.deepEqual(knownWorkers([2], ws), []);
  assert.deepEqual(knownWorkers([], ws), []);
});
