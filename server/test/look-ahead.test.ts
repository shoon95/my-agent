import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RunOptions } from '../src/adapters/claude/runner.ts';
import { CALENDAR_API, type GoogleDeps } from '../src/adapters/google/api.ts';
import { openDb } from '../src/infra/db.ts';
import type { ChatEvent } from '../src/modules/chat/events.ts';
import { upcomingEvents } from '../src/modules/connections/news.ts';
import { Store } from '../src/modules/messages/store.ts';
import { aheadText, localDate, pastSuggestions, recordNote } from '../src/modules/routines/ahead.ts';
import { judgeCheck } from '../src/modules/routines/check.ts';
import { holidayLine, holidaysAhead, koreanHolidays } from '../src/modules/routines/holidays.ts';
import {
  type Routine,
  RoutineScheduler,
  type RoutineSchedulerOptions,
  RoutineStore,
} from '../src/modules/routines/store.ts';
import type { Run } from '../src/modules/runs/store.ts';
import { FakeRunner } from './fake-runner.ts';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const SEOUL = 'Asia/Seoul';
/** 서울 2026-09-01 12:00. 추석(9/24~26)이 45일 안에 있다. */
const NOON = Date.UTC(2026, 8, 1, 3);

const dates = (year: number, name: RegExp) =>
  koreanHolidays(year)
    .filter((h) => name.test(h.name))
    .map((h) => h.date);

test('공휴일: 설날·추석·부처님오신날은 음력으로 구하고, 2026년 대체공휴일이 맞다', () => {
  assert.deepEqual(dates(2026, /^설날/), ['2026-02-16', '2026-02-17', '2026-02-18']);
  assert.deepEqual(dates(2026, /^추석/), ['2026-09-24', '2026-09-25', '2026-09-26']);
  assert.deepEqual(dates(2026, /^부처님/), ['2026-05-24']);
  assert.deepEqual(dates(2026, /^대체/), ['2026-03-02', '2026-05-25', '2026-08-17', '2026-10-05']);
  // 현충일(토)·신정은 대체공휴일이 없다.
  assert.equal(dates(2026, /^현충일/).length, 1);
});

test('공휴일: 설 연휴의 일요일, 토·일요일과 겹친 국경일, 추석과 겹친 개천절은 다음 첫 평일을 쉰다', () => {
  // 2027 설 연휴 2/6(토)~2/8(월)에 일요일이 있다. 광복절(일)·개천절(일)·한글날(토)·성탄절(토)
  assert.deepEqual(dates(2027, /^대체/), [
    '2027-02-09',
    '2027-08-16',
    '2027-10-04',
    '2027-10-11',
    '2027-12-27',
  ]);
  // 2028 추석 연휴 10/2~10/4가 개천절(10/3)과 겹친다: 하루만 더 쉰다.
  assert.deepEqual(dates(2028, /^대체/), ['2028-10-05']);
  // 설날 연휴가 해를 넘어 1월에 걸쳐도 그해 것만 돌려준다.
  assert.ok(koreanHolidays(2028).every((h) => h.date.startsWith('2028-')));
});

test('공휴일: 오늘부터 며칠 안의 것만, 해를 넘겨서도 고르고 요일을 붙인다', () => {
  assert.deepEqual(holidaysAhead('2026-12-20', 14).map(holidayLine), [
    '- 2026-12-25(금) 성탄절',
    '- 2027-01-01(금) 신정',
  ]);
  assert.deepEqual(
    holidaysAhead('2026-09-25', 1).map((h) => h.name),
    ['추석'],
  );
  assert.equal(localDate(Date.UTC(2026, 11, 31, 16), SEOUL), '2027-01-01');
});

function db1() {
  const db = openDb(':memory:');
  db.exec(
    "INSERT INTO users(email, name, password_hash, created_at) VALUES ('x@example.invalid', 'x', 'h', 0)",
  );
  return db;
}

function addAsk(
  db: ReturnType<typeof db1>,
  at: number,
  question: string,
  status: string,
  answer: number | null,
) {
  db.prepare(
    `INSERT INTO asks(user_id, bot_id, question, options, status, answer, created_at, expires_at)
     VALUES (1, 'assistant', ?, ?, ?, ?, ?, ?)`,
  ).run(
    question,
    JSON.stringify([{ label: '예매해 줘' }, { label: '괜찮아' }]),
    status,
    answer,
    at,
    at + DAY,
  );
}

test('지난 제안: 30일 안의 그 봇 기록만 먼저 알린 것과 물음·답으로 오래된 것부터 보여 준다', () => {
  const db = db1();
  recordNote(
    db,
    { userId: 1, routineId: 1, botId: 'assistant', about: '추석 기차표 예매를 물어봄' },
    NOON - 3 * DAY,
  );
  recordNote(db, { userId: 1, routineId: 1, botId: 'assistant', about: '31일 전이라 빠짐' }, NOON - 31 * DAY);
  recordNote(db, { userId: 1, routineId: 2, botId: 'researcher', about: '다른 봇' }, NOON - DAY);
  addAsk(db, NOON - 3 * DAY + MIN, '추석 기차표 예매할까요?', 'answered', 1);
  addAsk(db, NOON - 2 * DAY, '선물 알아볼까요?', 'pending', null);
  addAsk(db, NOON - 2 * MIN, '방금 물음', 'pending', null);
  const lines = pastSuggestions(db, 1, 'assistant', NOON, SEOUL);
  assert.equal(lines.length, 4);
  assert.match(lines[0], /먼저 알림: 추석 기차표 예매를 물어봄$/);
  assert.match(lines[1], /물음: "추석 기차표 예매할까요\?" → 답: "괜찮아"$/);
  // 하루가 지난 기다림은 만료로 본다.
  assert.match(lines[2], /물음: "선물 알아볼까요\?" → 답 없이 만료됨$/);
  assert.match(lines[3], /물음: "방금 물음" → 답을 기다리는 중$/);
});

test('지난 제안: 먼저 알린 기록은 90일이 지나면 새로 남길 때 지운다', () => {
  const db = db1();
  recordNote(db, { userId: 1, routineId: 1, botId: 'assistant', about: '오래됨' }, NOON - 91 * DAY);
  recordNote(db, { userId: 1, routineId: 1, botId: 'assistant', about: '새것' }, NOON);
  const rows = db.prepare('SELECT about FROM check_notes').all() as Array<{ about: string }>;
  assert.deepEqual(
    rows.map((r) => r.about),
    ['새것'],
  );
});

test('앞일 자료: 공휴일·일정·지난 제안 세 칸을 두고, 없으면 없음으로 적는다', () => {
  const text = aheadText({
    now: NOON,
    timeZone: SEOUL,
    events: [{ at: NOON + DAY, line: '일정 "치과" 2026-09-02T15:00:00+09:00' }],
    history: [],
  });
  assert.match(
    text,
    /다가오는 공휴일\(오늘부터 45일\):\n- 2026-09-24\(목\) 추석 연휴\n- 2026-09-25\(금\) 추석/,
  );
  assert.match(text, /다가오는 일정\(오늘부터 21일, 연결한 캘린더\):\n- 일정 "치과"/);
  assert.match(text, /이 봇이 먼저 알린 것과 보낸 물음\(오래된 것부터\):\n- 없음$/);
});

test('다가오는 일정: 첫 페이지가 모두 걸러져도 더 있다는 안내는 기간 안 시각으로 남아 판단에 들어간다', async () => {
  const deps: GoogleDeps = {
    token: async () => 'tok',
    fetch: async () =>
      Response.json({
        timeZone: SEOUL,
        nextPageToken: 'p2',
        items: [{ summary: '긴 출장', start: { date: '2026-08-20' } }],
      }),
  };
  const items = await upcomingEvents(deps, NOON, NOON + 21 * DAY, SEOUL);
  assert.deepEqual(items, [{ at: NOON, line: '일정이 더 있어요(뒤쪽은 생략)' }]);
  const t = setup({
    speak: false,
    upcoming: async (_u, _r, from, to) => upcomingEvents(deps, from, to, SEOUL),
  });
  await t.run(NOON);
  assert.match(t.aheads[0], /- 일정이 더 있어요/);
});

test('check 루틴: 오늘의 종일 일정(오늘 0시 시작)은 다가오는 일정에 남는다', async () => {
  const t = setup({
    speak: false,
    upcoming: async () => [{ at: Date.UTC(2026, 7, 31, 15), line: '일정 "오늘 종일"' }],
  });
  await t.run(NOON);
  assert.match(t.aheads[0], /- 일정 "오늘 종일"/);
});

test('다가오는 일정: 기간·시작 순서로 묻고, 취소·시작 모름은 빼고, 더 있으면 알린다', async () => {
  const urls: URL[] = [];
  const deps: GoogleDeps = {
    token: async () => 'tok',
    fetch: async (url) => {
      if (!url.startsWith(CALENDAR_API)) throw new Error(`바깥 주소: ${url}`);
      urls.push(new URL(url));
      return Response.json({
        timeZone: SEOUL,
        nextPageToken: 'p2',
        items: [
          { summary: '가족 모임', start: { date: '2026-09-15' }, location: '본가' },
          { summary: '치과', start: { dateTime: '2026-09-02T15:00:00+09:00' } },
          { summary: '취소됨', status: 'cancelled', start: { dateTime: '2026-09-03T10:00:00+09:00' } },
          { summary: '시작 모름' },
          { summary: '이미 시작한 출장', start: { date: '2026-08-31' } },
          { summary: '오늘 종일', start: { date: '2026-09-01' } },
          { summary: '오늘 아침 회의', start: { dateTime: '2026-09-01T09:00:00+09:00' } },
          { summary: '기간 끝', start: { dateTime: new Date(NOON + 21 * DAY).toISOString() } },
        ],
      });
    },
  };
  const items = await upcomingEvents(deps, NOON, NOON + 21 * DAY, SEOUL);
  assert.deepEqual(
    items.map((i) => i.line),
    [
      '일정 "오늘 종일" 2026-09-01',
      '일정 "치과" 2026-09-02T15:00:00+09:00',
      '일정 "가족 모임" 2026-09-15 장소 본가',
      '일정이 더 있어요(뒤쪽은 생략)',
    ],
  );
  assert.equal(items[2].at, Date.UTC(2026, 8, 14, 15));
  const q = urls[0].searchParams;
  assert.deepEqual(
    [q.get('timeMin'), q.get('timeMax'), q.get('orderBy'), q.get('singleEvents')],
    [new Date(NOON).toISOString(), new Date(NOON + 21 * DAY).toISOString(), 'startTime', 'true'],
  );
});

/** 30분마다 도는 check 루틴과, 판단에 넘어온 앞일 자료를 남기는 스케줄러 */
function setup(o: {
  speak: boolean;
  reply?: boolean;
  upcoming?: RoutineSchedulerOptions['upcoming'];
  outsideNews?: RoutineSchedulerOptions['outsideNews'];
  hold?: Promise<void>;
  onSend?: () => void;
}) {
  const db = db1();
  const store = new RoutineStore(db, 1, SEOUL);
  const r = store.create(
    'assistant',
    {
      name: '알아서',
      kind: 'check',
      instruction: '알릴 게 있나 봐 줘',
      schedule: { kind: 'interval', minutes: 30 },
    },
    NOON - 30 * MIN,
  );
  const aheads: string[] = [];
  const prompts: string[] = [];
  const privates: boolean[] = [];
  let now = NOON;
  const s = new RoutineScheduler(db, {
    timeZone: SEOUL,
    now: () => now,
    upcoming: o.upcoming,
    outsideNews: o.outsideNews,
    chat: () => ({
      send: (
        _t: string,
        listener: (e: ChatEvent) => void,
        _b: string,
        opts: { prompt: string; readPrivate?: boolean },
      ) => {
        prompts.push(opts.prompt);
        o.onSend?.();
        privates.push(opts.readPrivate === true);
        listener({ type: 'run', run: { id: 7, status: 'queued' } as Run });
        listener({
          type: 'run',
          run: { id: 7, status: 'done', replyMessageId: o.reply === false ? null : 9 } as Run,
        });
        return Promise.resolve();
      },
    }),
    judge: async (_u, _r, _news, ahead) => {
      aheads.push(ahead);
      await o.hold;
      return o.speak ? { speak: true, about: '추석 기차표를 미리 알아볼지 물어봄' } : { speak: false };
    },
  });
  const run = async (at: number) => {
    now = at;
    store.update(r.id, { enabled: true }, at);
    db.prepare('UPDATE routines SET next_run_at = ? WHERE id = ?').run(at, r.id);
    await s.tick();
    await s.idle();
  };
  // 루틴 설정은 그대로 두고 시각만 옮겨 스케줄러를 한 바퀴 돌린다.
  const tickAt = async (at: number, wait = true) => {
    now = at;
    await s.tick();
    if (wait) await s.idle();
  };
  return { db, r, store, aheads, prompts, privates, run, tickAt, idle: () => s.idle() };
}

test('check 루틴: 새 소식이 없어도 다가오는 공휴일·일정을 판단에 넘기고, 말하면 봇 자료에도 넣는다', async () => {
  const seen: Array<[number, number]> = [];
  const t = setup({
    speak: true,
    upcoming: async (_u, _r, from, to) => {
      seen.push([from, to]);
      return [
        { at: NOON + DAY, line: '일정 "치과"' },
        { at: NOON + 30 * DAY, line: '기간 밖 일정' },
      ];
    },
  });
  await t.run(NOON);
  assert.deepEqual(seen, [[NOON, NOON + 21 * DAY]]);
  assert.match(t.aheads[0], /- 2026-09-25\(금\) 추석/);
  assert.match(t.aheads[0], /- 일정 "치과"/);
  assert.doesNotMatch(t.aheads[0], /기간 밖/);
  assert.match(t.prompts[0], /이미 물었거나 사용자가 거절한 일은 다시 묻지 않는다/);
  assert.match(t.prompts[0], /- 2026-09-25\(금\) 추석/);
});

test('check 루틴: 말해서 답을 남겼으면 판단 메모를 남기고, 다음 판단에 지난 제안으로 넘긴다', async () => {
  const t = setup({ speak: true });
  await t.run(NOON);
  await t.run(NOON + 4 * 60 * MIN);
  assert.match(t.aheads[0], /보낸 물음\(오래된 것부터\):\n- 없음/);
  assert.match(t.aheads[1], /먼저 알림: 추석 기차표를 미리 알아볼지 물어봄/);

  // 봇이 조용히 끝냈거나(말하지 않음) 판단이 말하지 않기로 하면 남기지 않는다.
  for (const o of [{ speak: true, reply: false }, { speak: false }]) {
    const u = setup(o);
    await u.run(NOON);
    assert.equal((u.db.prepare('SELECT COUNT(*) AS n FROM check_notes').get() as { n: number }).n, 0);
  }
});

test('check 루틴: 다가오는 일정을 읽지 못해도 공휴일과 지난 제안으로 판단한다', async () => {
  const t = setup({
    speak: false,
    upcoming: async () => {
      throw new Error('연결 끊김');
    },
  });
  await t.run(NOON);
  assert.equal(t.aheads.length, 1);
  assert.match(t.aheads[0], /다가오는 일정\(오늘부터 21일, 연결한 캘린더\):\n- 없음/);
});

test('judgeCheck: 앞일 자료를 경계 표시 안에 넣고, 미리 챙길 일과 지난 제안 기준을 알려 준다', async () => {
  const runner = new FakeRunner();
  runner.next = () => [
    {
      type: 'done',
      sessionId: 's',
      text: 'SILENT',
      model: 'haiku',
      costUsd: 0,
      usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0 },
    },
  ];
  const db = db1();
  await judgeCheck(
    {
      runner,
      model: 'haiku',
      cwd: '/tmp',
      timeZone: SEOUL,
      store: new Store(db, 1),
      memory: () => '',
      openTasks: () => [],
    },
    { botId: 'assistant', instruction: '봐 줘' } as Routine,
    '',
    '다가오는 공휴일(오늘부터 45일):\n- 2026-09-25(금) 추석',
  );
  const call = runner.calls[0] as RunOptions;
  const tag = /<자료-([0-9a-f]{32})>/.exec(call.prompt)?.[1];
  const inside = call.prompt.split(`<자료-${tag}>`)[1].split(`</자료-${tag}>`)[0];
  assert.match(inside, /2026-09-25\(금\) 추석/);
  assert.match(call.systemPrompt, /명절·연휴 교통편 예매/);
  assert.match(call.systemPrompt, /지난번에 먼저 알렸거나 물은 일/);
});

test('check 루틴: 일정·지난 제안을 지시에 넣으면 개인 내용을 읽은 실행으로 보내고, 공휴일뿐이면 그러지 않는다', async () => {
  const withEvents = setup({ speak: true, upcoming: async () => [{ at: NOON + DAY, line: '일정 "치과"' }] });
  await withEvents.run(NOON);
  assert.deepEqual(withEvents.privates, [true]);

  const plain = setup({ speak: true });
  await plain.run(NOON);
  // 처음엔 공휴일뿐이라 올리지 않는다. 말한 뒤에는 지난 판단 메모가 들어가 올린다.
  await plain.run(NOON + 4 * 60 * MIN);
  assert.deepEqual(plain.privates, [false, true]);
});

test('check 루틴: 같은 봇의 다른 살피기가 판단·말하기 중이면 건너뛰지 않고 미뤘다가, 그 기록을 보고 판단한다', async () => {
  const t = setup({ speak: true });
  const second = t.store.create(
    'assistant',
    { name: '또 살피기', kind: 'check', instruction: '봐 줘', schedule: { kind: 'interval', minutes: 30 } },
    NOON - 30 * MIN,
  );
  t.db.prepare('UPDATE routines SET next_run_at = ? WHERE id = ?').run(NOON, second.id);
  await t.run(NOON);
  assert.equal(t.aheads.length, 1);
  assert.deepEqual(t.store.history(second.id), [], '건너뛴 기록을 남기지 않는다');
  assert.equal(t.store.get(second.id)?.nextRunAt, NOON + MIN, '한 바퀴 뒤 다시 본다');
  await t.tickAt(NOON + MIN);
  assert.equal(t.aheads.length, 2);
  assert.match(t.aheads[1], /먼저 알림: 추석 기차표를 미리 알아볼지 물어봄/);
});

test('check 루틴: 판단하는 동안 앞 루틴의 종류를 바꿔도 그 실행이 끝날 때까지 같은 봇의 다음 판단을 미룬다', async () => {
  let release = () => {};
  const t = setup({ speak: true, hold: new Promise<void>((r) => (release = r)) });
  const second = t.store.create(
    'assistant',
    { name: '또 살피기', kind: 'check', instruction: '봐 줘', schedule: { kind: 'interval', minutes: 30 } },
    NOON - 30 * MIN,
  );
  t.db.prepare('UPDATE routines SET next_run_at = ? WHERE id = ?').run(NOON + 31 * MIN, second.id);
  t.db.prepare('UPDATE routines SET next_run_at = ? WHERE id = ?').run(NOON, t.r.id);
  await t.tickAt(NOON, false);
  while (t.aheads.length < 1) await new Promise((r) => setImmediate(r));
  t.db.prepare("UPDATE routines SET kind = 'task' WHERE id = ?").run(t.r.id);
  await t.tickAt(NOON + 31 * MIN, false);
  assert.equal(t.aheads.length, 1, '앞 실행이 끝나기 전에는 판단하지 않는다');
  assert.equal(t.store.get(second.id)?.nextRunAt, NOON + 32 * MIN);
  release();
  await t.idle();
  await t.tickAt(NOON + 32 * MIN);
  assert.equal(t.aheads.length, 2);
});

/** 같은 봇의 두 번째 check 루틴(30분 간격)을 만든다. */
function secondCheck(t: ReturnType<typeof setup>, next: number, more: Record<string, unknown> = {}) {
  const second = t.store.create(
    'assistant',
    {
      name: '또 살피기',
      kind: 'check',
      instruction: '봐 줘',
      schedule: { kind: 'interval', minutes: 30 },
      ...more,
    },
    NOON - 30 * MIN,
  );
  t.db.prepare('UPDATE routines SET next_run_at = ? WHERE id = ?').run(next, second.id);
  return second;
}

test('check 루틴: 미룬 때가 끝나는 때(endAt)를 넘으면 미루지 않고 건너뛴 기록을 남긴다', async () => {
  const t = setup({ speak: true });
  const second = secondCheck(t, NOON, { endAt: NOON + 30_000 });
  await t.run(NOON);
  const [h] = t.store.history(second.id) ?? [];
  assert.equal(h?.status, 'skipped');
  assert.match(h?.note ?? '', /끝나는 때가 지났어요/);
  assert.equal(t.aheads.length, 1);
  assert.deepEqual(
    [t.store.get(second.id)?.enabled, t.store.get(second.id)?.nextRunAt],
    [false, null],
    '꺼서 다시 돌지 않는다',
  );
  await t.tickAt(NOON + MIN);
  assert.equal(t.aheads.length, 1);
});

test('check 루틴: 바깥 새 소식을 읽는 사이 같은 봇의 다른 판단이 시작돼도, 마지막 한 번 실행을 잃지 않고 미뤘다가 돈다', async () => {
  let release = () => {};
  let open = () => {};
  const gate = new Promise<void>((r) => (open = r));
  let reading = false;
  const t = setup({
    speak: false,
    hold: new Promise<void>((r) => (release = r)),
    outsideNews: async (_u, r) => {
      if (r.name !== '또 살피기') return [];
      reading = true;
      await gate;
      return [{ at: NOON + 30_000, line: '새 메일' }];
    },
  });
  const second = t.store.create(
    'assistant',
    { name: '또 살피기', kind: 'check', instruction: '봐 줘', schedule: { kind: 'once', at: NOON + MIN } },
    NOON - 30 * MIN,
  );
  t.db.prepare('UPDATE routines SET seen_at = ? WHERE id = ?').run(NOON, second.id);
  t.db.prepare('UPDATE routines SET next_run_at = ? WHERE id = ?').run(NOON + 31 * MIN, t.r.id);
  // 뒤 루틴이 먼저 돌아 바깥 새 소식을 읽기 시작한다(이때는 앞 판단이 없다).
  await t.tickAt(NOON + MIN, false);
  while (!reading) await new Promise((r) => setImmediate(r));
  assert.equal(t.store.get(second.id)?.enabled, false, '마지막 실행이라 꺼졌다');
  // 읽는 사이 앞 루틴이 판단을 시작한다.
  t.db.prepare('UPDATE routines SET next_run_at = ? WHERE id = ?').run(NOON + MIN, t.r.id);
  await t.tickAt(NOON + MIN, false);
  while (t.aheads.length < 1) await new Promise((r) => setImmediate(r));
  open();
  while (t.store.get(second.id)?.nextRunAt !== NOON + 2 * MIN) await new Promise((r) => setImmediate(r));
  assert.equal(t.store.get(second.id)?.enabled, true, '읽은 뒤 막혀도 미룬 한 번은 돈다');
  assert.deepEqual(t.store.history(second.id), [], '건너뛴 기록을 남기지 않는다');
  release();
  await t.idle();
  await t.tickAt(NOON + 2 * MIN);
  assert.equal(t.aheads.length, 2);
  assert.equal(t.store.get(second.id)?.enabled, false, '돈 뒤에는 다시 꺼진다');
});

test('check 루틴: 캘린더 시간대로 오늘인 종일 일정이 회원 시간대 자정보다 일러도 남는다', async () => {
  const t = setup({
    speak: false,
    upcoming: async () => [{ at: NOON - 20 * 60 * MIN, line: '일정 "오늘 종일(다른 시간대)"' }],
  });
  await t.run(NOON);
  assert.match(t.aheads[0], /오늘 종일\(다른 시간대\)/);
});

test('check 루틴: 봇이 답하는 사이 루틴이 지워져도 판단 메모를 남기고 같은 봇의 다음 판단을 막지 않는다', async () => {
  let t: ReturnType<typeof setup>;
  t = setup({ speak: true, onSend: () => t.db.prepare('DELETE FROM routines WHERE id = ?').run(t.r.id) });
  await t.run(NOON);
  const notes = t.db.prepare('SELECT about FROM check_notes').all() as { about: string }[];
  assert.deepEqual(
    notes.map((n) => n.about),
    ['추석 기차표를 미리 알아볼지 물어봄'],
  );
  secondCheck(t, NOON + MIN);
  await t.tickAt(NOON + MIN);
  assert.equal(t.aheads.length, 2);
  assert.match(t.aheads[1], /먼저 알림: 추석 기차표/);
});

test('check 루틴: 바깥 새 소식을 읽는 사이 사용자가 예약을 바꿨으면, 미루거나 끄지 않고 바꾼 설정을 그대로 둔다', async () => {
  let release = () => {};
  let open = () => {};
  const gate = new Promise<void>((r) => (open = r));
  let reading = false;
  const t = setup({
    speak: false,
    hold: new Promise<void>((r) => (release = r)),
    outsideNews: async (_u, r) => {
      if (r.name !== '또 살피기') return [];
      reading = true;
      await gate;
      return [{ at: NOON + 30_000, line: '새 메일' }];
    },
  });
  const second = t.store.create(
    'assistant',
    { name: '또 살피기', kind: 'check', instruction: '봐 줘', schedule: { kind: 'interval', minutes: 30 } },
    NOON - 30 * MIN,
  );
  t.db
    .prepare('UPDATE routines SET seen_at = ?, next_run_at = ? WHERE id = ?')
    .run(NOON, NOON + MIN, second.id);
  t.db.prepare('UPDATE routines SET next_run_at = ? WHERE id = ?').run(NOON + 31 * MIN, t.r.id);
  await t.tickAt(NOON + MIN, false);
  while (!reading) await new Promise((r) => setImmediate(r));
  // 읽는 사이 사용자가 내일 한 번 도는 예약으로 바꾸고, 앞 루틴이 판단을 시작한다.
  const tomorrow = NOON + DAY;
  t.store.update(second.id, { schedule: { kind: 'once', at: tomorrow } }, NOON + MIN + 1000);
  t.db.prepare('UPDATE routines SET next_run_at = ? WHERE id = ?').run(NOON + MIN, t.r.id);
  await t.tickAt(NOON + MIN, false);
  while (t.aheads.length < 1) await new Promise((r) => setImmediate(r));
  open();
  // 앞 판단이 끝나기 전에 뒤 루틴이 읽기를 마치고 막히는 경로를 지나게 한다.
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  release();
  await t.idle();
  const after = t.store.get(second.id);
  assert.deepEqual(
    [after?.enabled, after?.nextRunAt, after?.schedule],
    [true, tomorrow, { kind: 'once', at: tomorrow }],
  );
  assert.deepEqual(t.store.history(second.id), []);
});
