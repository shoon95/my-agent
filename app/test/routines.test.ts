import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Routine, RoutineRun } from '../src/features/routines/api.ts';
import { changedFields, draftFromRoutine, emptyDraft, normalizeTime, type RoutineDraft, validateRoutine } from '../src/features/routines/form.ts';
import { describeSchedule, formatUpcoming, hasRunning, nextText, routineRows, runSummary } from '../src/features/routines/format.ts';
import { assistantChecks, checksOn, checksToChange, DEFAULT_CHECK, describeQuiet, findOrCreateCheck, proactiveError, validateSettings } from '../src/features/settings/form.ts';

const now = new Date(2026, 11, 8, 15, 0).getTime();
const routine = (extra: Partial<Routine> = {}): Routine => ({
  id: 1,
  botId: 'assistant',
  name: '아침 브리핑',
  kind: 'task',
  instruction: '오늘 일정 정리',
  schedule: { kind: 'daily', time: '08:00' },
  quiet: false,
  enabled: true,
  endAt: null,
  nextRunAt: new Date(2026, 11, 9, 8, 0).getTime(),
  lastRunAt: null,
  createdAt: 0,
  updatedAt: 0,
  ...extra,
});
const draft = (extra: Partial<RoutineDraft>): RoutineDraft => ({ ...emptyDraft(now), name: '이름', instruction: '지시', ...extra });
const scheduleOf = (extra: Partial<RoutineDraft>) => {
  const v = validateRoutine(draft(extra), now);
  return v.ok ? v.input.schedule : v.errors;
};

test('폼의 일정 입력은 서버 일정 모양으로 바뀐다', () => {
  assert.deepEqual(scheduleOf({ kind: 'daily', time: '9:05' }), { kind: 'daily', time: '09:05' });
  assert.deepEqual(scheduleOf({ kind: 'weekly', days: [3, 1], time: '09:00' }), { kind: 'weekly', days: [1, 3], time: '09:00' });
  assert.deepEqual(scheduleOf({ kind: 'interval', every: '3', unit: 'hour' }), { kind: 'interval', minutes: 180 });
  assert.deepEqual(scheduleOf({ kind: 'interval', every: '45', unit: 'min' }), { kind: 'interval', minutes: 45 });
  assert.deepEqual(scheduleOf({ kind: 'once', date: '2026-12-09', time: '07:30' }), { kind: 'once', at: new Date(2026, 11, 9, 7, 30).getTime() });
});

test('틀린 입력은 그 칸에 고칠 말을 붙이고 보내지 않는다', () => {
  assert.deepEqual(scheduleOf({ kind: 'daily', time: '24:00' }), { time: '시각은 00:00~23:59로 적어 주세요.' });
  assert.deepEqual(scheduleOf({ kind: 'weekly', days: [] }), { days: '요일을 하나 이상 골라 주세요.' });
  assert.ok('every' in (scheduleOf({ kind: 'interval', every: '10', unit: 'min' }) as object));
  assert.ok('every' in (scheduleOf({ kind: 'interval', every: '169', unit: 'hour' }) as object));
  assert.deepEqual(scheduleOf({ kind: 'once', date: '2026-12-08', time: '14:00' }), { date: '지금보다 뒤의 때를 골라 주세요.' });
  assert.ok('date' in (scheduleOf({ kind: 'once', date: '2026-02-30', time: '14:00' }) as object));
  const v = validateRoutine(draft({ name: ' ', instruction: '가'.repeat(2001), endDate: '2026-12-07' }), now);
  assert.equal(v.ok, false);
  assert.deepEqual(Object.keys(v.ok ? {} : v.errors).sort(), ['endDate', 'instruction', 'name']);
});

test('종료일은 그날 끝까지 돌고, 비우면 끝나는 날이 없다', () => {
  const v = validateRoutine(draft({ endDate: '2026-12-31' }), now);
  assert.ok(v.ok);
  assert.equal(v.input.endAt, new Date(2026, 11, 31, 23, 59, 59, 999).getTime());
  const none = validateRoutine(draft({ endDate: '' }), now);
  assert.equal(none.ok && none.input.endAt, null);
});

test('저장된 예약을 폼으로 열었다 그대로 저장하면 바뀐 항목이 없다', () => {
  for (const schedule of [
    { kind: 'weekly', days: [1, 3], time: '09:00' },
    { kind: 'interval', minutes: 90 },
    { kind: 'interval', minutes: 120 },
    // 이미 지난 한 번 실행도 손대지 않으면 그대로 둔다(지금보다 뒤여야 한다는 검사를 하지 않는다).
    { kind: 'once', at: now - 60_000 },
  ] as const) {
    const r = routine({ schedule, endAt: new Date(2026, 11, 20, 10, 0).getTime() });
    const v = validateRoutine(draftFromRoutine(r, now), now, r);
    assert.ok(v.ok, JSON.stringify(schedule));
    assert.deepEqual(changedFields(r, v.input), {});
  }
  const r = routine();
  const v = validateRoutine({ ...draftFromRoutine(r, now), name: '새 이름', time: '07:00', quiet: true }, now, r);
  assert.ok(v.ok);
  assert.deepEqual(changedFields(r, v.input), { name: '새 이름', quiet: true, schedule: { kind: 'daily', time: '07:00' } });
});

test('일정은 사람 말로 보인다', () => {
  assert.equal(describeSchedule({ kind: 'daily', time: '09:00' }, now), '매일 09:00');
  assert.equal(describeSchedule({ kind: 'weekly', days: [0, 1, 3], time: '09:00' }, now), '매주 월·수·일 09:00');
  assert.equal(describeSchedule({ kind: 'weekly', days: [1, 2, 3, 4, 5], time: '07:00' }, now), '평일 07:00');
  assert.equal(describeSchedule({ kind: 'weekly', days: [0, 6], time: '10:00' }, now), '주말 10:00');
  assert.equal(describeSchedule({ kind: 'interval', minutes: 180 }, now), '3시간마다');
  assert.equal(describeSchedule({ kind: 'interval', minutes: 30 }, now), '30분마다');
  assert.equal(describeSchedule({ kind: 'interval', minutes: 2880 }, now), '2일마다');
  assert.equal(describeSchedule({ kind: 'once', at: new Date(2026, 11, 9, 7, 5).getTime() }, now), '12월 9일 07:05 한 번');
  assert.equal(describeSchedule({ kind: 'once', at: new Date(2027, 0, 2, 9, 0).getTime() }, now), '2027년 1월 2일 09:00 한 번');
});

test('다음 때는 켜져 있을 때만 보이고, 꺼졌으면 까닭을 보인다', () => {
  assert.equal(nextText(routine(), now), '다음 내일 오전 8:00');
  assert.equal(nextText(routine({ enabled: false, nextRunAt: null }), now), '꺼짐');
  assert.equal(nextText(routine({ enabled: false, nextRunAt: null, endAt: now - 1 }), now), '종료일이 지나 꺼짐');
  assert.equal(nextText(routine({ enabled: false, nextRunAt: null, schedule: { kind: 'once', at: now - 1 }, lastRunAt: now - 1 }), now), '실행을 마쳐 꺼짐');
});

test('앞으로 올 때는 오늘·내일·날짜로 보인다', () => {
  assert.equal(formatUpcoming(new Date(2026, 11, 8, 21, 0).getTime(), now), '오늘 오후 9:00');
  assert.equal(formatUpcoming(new Date(2026, 11, 9, 0, 30).getTime(), now), '내일 오전 12:30');
  assert.equal(formatUpcoming(new Date(2026, 11, 24, 9, 0).getTime(), now), '12월 24일 오전 9:00');
  assert.equal(formatUpcoming(new Date(2027, 0, 1, 9, 0).getTime(), now), '2027년 1월 1일 오전 9:00');
});

test('실행 기록 요약은 서버 사유가 먼저이고, 없으면 상태 설명이다', () => {
  const run = (status: RoutineRun['status'], note: string | null = null): RoutineRun => ({ id: 1, routineId: 1, runId: null, status, note, createdAt: now });
  assert.equal(runSummary(run('skipped', '오늘 먼저 말 걸기 상한(6번)에 닿았어요.')), '오늘 먼저 말 걸기 상한(6번)에 닿았어요.');
  assert.equal(runSummary(run('silent')), '알릴 것이 없어 대화에 남기지 않았어요.');
  assert.equal(runSummary(run('done')), '대화에 결과를 남겼어요.');
});

test('예약 목록은 봇 순서대로 묶고, 목록에 없는 봇은 뒤에 붙인다', () => {
  const rows = routineRows(
    [routine({ id: 1, botId: 'coder' }), routine({ id: 2 }), routine({ id: 3, botId: 'gone', kind: 'check' })],
    ['assistant', 'coder', 'researcher'],
    (id) => id.toUpperCase(),
  );
  assert.deepEqual(
    rows.map((r) => (r.kind === 'header' ? `${r.title}(${r.count})` : r.key)),
    ['ASSISTANT(1)', 'r-2', 'CODER(1)', 'r-1', 'GONE(1)', 'r-3'],
  );
  assert.equal(routineRows([], ['assistant'], String)[0].kind, 'empty');
});

test('도는 실행이 맨 위가 아니어도(뒤에 건너뜀이 쌓여도) 실행 중으로 본다', () => {
  const run = (id: number, status: RoutineRun['status']): RoutineRun => ({ id, routineId: 1, runId: null, status, note: null, createdAt: id });
  assert.equal(hasRunning([run(3, 'skipped'), run(2, 'running'), run(1, 'done')]), true);
  assert.equal(hasRunning([run(3, 'skipped'), run(2, 'done')]), false);
  assert.equal(hasRunning([]), false);
});

test('조용한 시간 설정은 검사해 서버 모양으로 바꾸고, 밤을 넘으면 다음 날로 보인다', () => {
  assert.deepEqual(validateSettings({ quietStart: '23:00', quietEnd: '7:30' }), {
    ok: true,
    settings: { quietStart: '23:00', quietEnd: '07:30' },
  });
  const bad = validateSettings({ quietStart: '25:00', quietEnd: '08:00' });
  assert.deepEqual(Object.keys(bad.ok ? {} : bad.errors).sort(), ['quietStart']);
  assert.equal(describeQuiet({ quietStart: '23:00', quietEnd: '08:00' }), '23:00 ~ 다음 날 08:00');
  assert.equal(describeQuiet({ quietStart: '13:00', quietEnd: '14:00' }), '13:00 ~ 14:00');
  assert.equal(describeQuiet({ quietStart: '08:00', quietEnd: '08:00' }), '없음');
  assert.equal(normalizeTime('7:5'), null);
});

test('비서가 먼저 알려 주기는 비서의 알아서 확인 예약만 보고, 하나라도 켜져 있으면 켜짐이다', () => {
  const list = [
    routine({ id: 1, kind: 'check', enabled: false }),
    routine({ id: 2, kind: 'task', enabled: true }),
    routine({ id: 3, kind: 'check', botId: 'researcher', enabled: true }),
    routine({ id: 4, kind: 'check', enabled: true }),
  ];
  const checks = assistantChecks(list);
  assert.deepEqual(checks.map((r) => r.id), [1, 4]);
  assert.equal(checksOn(checks), true);
  assert.equal(checksOn(checks.map((r) => ({ ...r, enabled: false }))), false);
  assert.equal(checksOn([]), false);
});

test('먼저 알려 주기: 원하는 값과 다른 예약만 보내고, 없으면 비서의 확인 예약을 새로 만든다', () => {
  const list = [routine({ id: 1, kind: 'check', enabled: true }), routine({ id: 2, kind: 'check', enabled: false })];
  // 일부만 켜진 뒤 다시 켜면 꺼진 것만 보낸다(켜진 것을 끄지 않는다).
  assert.deepEqual(checksToChange(list, true).map((r) => r.id), [2]);
  assert.deepEqual(checksToChange(list, false).map((r) => r.id), [1]);
  assert.equal(DEFAULT_CHECK.botId, 'assistant');
  assert.equal(DEFAULT_CHECK.kind, 'check');
  assert.equal(DEFAULT_CHECK.quiet, true);
  assert.deepEqual(DEFAULT_CHECK.schedule, { kind: 'interval', minutes: 15 });
});

test('먼저 알려 주기: 예약 개수 한도면 다시 시도 대신 지울 곳을 안내한다', () => {
  assert.match(proactiveError('too_many_routines', true), /예약 화면에서 쓰지 않는 예약을 지운/);
  assert.match(proactiveError(null, true), /켜지 못했어요/);
  assert.match(proactiveError('offline', false), /바꾸지 못했어요/);
});

test('먼저 알려 주기: 만들기 응답을 놓친 뒤 다시 켜면 서버에 있는 확인 예약을 쓰고 새로 만들지 않는다', async () => {
  let creates = 0;
  const create = async () => {
    creates++;
    return routine({ id: 9, kind: 'check' });
  };
  // 서버에는 앞서 만든 예약이 있다(응답만 놓침) → 만들지 않고 그것을 쓴다.
  const existing = await findOrCreateCheck(async () => [routine({ id: 1 }), routine({ id: 7, kind: 'check', enabled: false })], create);
  assert.deepEqual(existing.routines.map((r) => r.id), [7]);
  assert.equal(existing.created, false);
  assert.equal(creates, 0);
  // 정말 없으면 한 번만 만든다.
  const made = await findOrCreateCheck(async () => [routine({ id: 1 })], create);
  assert.deepEqual(made.routines.map((r) => r.id), [9]);
  assert.equal(made.created, true);
  assert.equal(creates, 1);
});
