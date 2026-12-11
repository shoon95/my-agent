import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CALENDAR_API, GMAIL_API, type GoogleDeps } from '../src/adapters/google/api.ts';
import {
  autoRead,
  changedEvents,
  googleNews,
  newMail,
  zonedMidnight,
} from '../src/modules/connections/news.ts';

// 바깥에 나가지 않는 흉내 Google. 받은 요청을 남기고 경로별 답을 돌려준다.
type Sent = { url: URL };
const T = Date.UTC(2026, 11, 11, 3); // 서울 12/11 12:00
const MIN = 60_000;
const SINCE = T - 15 * MIN;

function google(answer: (u: URL) => Response | Promise<Response>) {
  const sent: Sent[] = [];
  const deps: GoogleDeps = {
    token: async () => 'tok',
    fetch: async (url) => {
      const u = new URL(url);
      if (!url.startsWith(GMAIL_API) && !url.startsWith(CALENDAR_API)) throw new Error(`바깥 주소: ${url}`);
      sent.push({ url: u });
      return answer(u);
    },
  };
  return { deps, sent };
}

const headers = (o: Record<string, string>) => Object.entries(o).map(([name, value]) => ({ name, value }));
const mail = (id: string, at: number, subject: string, snippet = '') => ({
  id,
  internalDate: String(at),
  snippet,
  payload: { headers: headers({ From: 'Kim <kim@example.com>', Subject: subject }) },
});

test('메일: 받은편지함(광고·소셜 제외)에서 창 안에 받은 메일만 오래된 것부터, 머리만 받는다', async () => {
  const box: Record<string, unknown> = {
    m1: mail('m1', T - 5 * MIN, '견적서 회신 부탁', 'It&#39;s 내일까지 답 주세요'),
    m2: mail('m2', T - 10 * MIN, '회의록'),
    m3: mail('m3', SINCE, '창 시작과 같음(이미 본 것)'),
    m4: mail('m4', T + 1, '창 뒤'),
  };
  const g = google((u) =>
    u.pathname.endsWith('/messages')
      ? Response.json({ messages: [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }, { id: 'm4' }, { id: '../x' }] })
      : Response.json(box[u.pathname.split('/').at(-1) as string] ?? {}),
  );
  const items = await newMail(g.deps, SINCE, T);
  assert.deepEqual(
    items.map((i) => i.line),
    [
      '메일 받음(Kim <kim@example.com>): "회의록"',
      '메일 받음(Kim <kim@example.com>): "견적서 회신 부탁" It\'s 내일까지 답 주세요',
    ],
  );
  const q = g.sent[0]?.url.searchParams.get('q') ?? '';
  assert.match(q, /^in:inbox -category:promotions -category:social after:\d+$/);
  assert.equal(Number(q.split('after:')[1]), Math.floor(SINCE / 1000));
  const get = g.sent.find((s) => s.url.pathname.endsWith('/m1'))?.url;
  assert.equal(get?.searchParams.get('format'), 'metadata');
  assert.ok(
    !g.sent.some((s) => s.url.pathname.includes('..') || s.url.pathname.endsWith('/x')),
    '이상한 id는 부르지 않는다',
  );
});

test('일정: 창 안에서 새로 생김·바뀜·취소됨을 가르고, 이미 끝난 일정은 뺀다', async () => {
  const iso = (ms: number) => new Date(ms).toISOString();
  const tomorrow = { dateTime: '2026-12-12T15:00:00+09:00' };
  const g = google(() =>
    Response.json({
      items: [
        {
          summary: '치과',
          created: iso(T - 3 * MIN),
          updated: iso(T - 3 * MIN),
          start: tomorrow,
          end: { dateTime: '2026-12-12T16:00:00+09:00' },
          location: '역 앞',
        },
        {
          summary: '팀 회의',
          created: iso(T - 9 * 24 * 60 * MIN),
          updated: iso(T - 4 * MIN),
          start: tomorrow,
          end: { dateTime: '2026-12-12T16:00:00+09:00' },
        },
        { summary: '저녁 약속', status: 'cancelled', created: iso(T - 60 * MIN), updated: iso(T - 2 * MIN) },
        {
          summary: '끝난 일정',
          created: iso(T - 60 * MIN),
          updated: iso(T - 1 * MIN),
          start: { dateTime: iso(T - 60 * MIN) },
          end: { dateTime: iso(T - 30 * MIN) },
        },
        {
          summary: '오래전 바뀜',
          created: iso(T - 60 * MIN),
          updated: iso(SINCE),
          start: tomorrow,
          end: tomorrow,
        },
        {
          summary: '종일',
          created: iso(T - 7 * MIN),
          updated: iso(T - 7 * MIN),
          start: { date: '2026-12-20' },
          end: { date: '2026-12-21' },
        },
      ],
    }),
  );
  const items = await changedEvents(g.deps, SINCE, T, 'Asia/Seoul');
  assert.deepEqual(
    items.map((i) => i.line),
    [
      '일정 새로 생김: "종일" 2026-12-20',
      '일정 바뀜: "팀 회의" 2026-12-12T15:00:00+09:00',
      '일정 새로 생김: "치과" 2026-12-12T15:00:00+09:00 장소 역 앞',
      '일정 취소됨: "저녁 약속"',
    ],
  );
  const q = g.sent[0]?.url.searchParams;
  assert.deepEqual(
    [q?.get('updatedMin'), q?.get('showDeleted'), q?.get('singleEvents'), g.sent[0]?.url.pathname],
    [iso(SINCE), 'true', 'true', '/calendar/v3/calendars/primary/events'],
  );
});

test('합치기: 한쪽이 실패해도(권한 없음) 다른 쪽 소식은 시각 순서로 돌려준다', async () => {
  const g = google((u) =>
    u.hostname === 'gmail.googleapis.com'
      ? new Response('{}', { status: 403 })
      : Response.json({
          items: [
            {
              summary: '치과',
              created: new Date(T - MIN).toISOString(),
              updated: new Date(T - MIN).toISOString(),
              start: { date: '2026-12-20' },
              end: { date: '2026-12-21' },
            },
          ],
        }),
  );
  const items = await googleNews(g.deps, SINCE, T, 'Asia/Seoul');
  assert.deepEqual(
    items.map((i) => i.line),
    ['일정 새로 생김: "치과" 2026-12-20'],
  );
});

test('메일: 한 통이 사라져도(404) 나머지는 읽고, 더 온 메일이 있으면 한 줄로 알린다', async () => {
  const g = google((u) => {
    if (u.pathname.endsWith('/messages'))
      return Response.json({
        messages: [{ id: 'm1' }, { id: 'gone' }],
        nextPageToken: 'n',
        resultSizeEstimate: 30,
      });
    if (u.pathname.endsWith('/gone')) return new Response('{}', { status: 404 });
    return Response.json(mail('m1', T - MIN, '남은 메일'));
  });
  assert.deepEqual(
    (await newMail(g.deps, SINCE, T)).map((i) => i.line),
    ['메일이 더 왔어요(오래된 약 28통은 생략)', '메일 받음(Kim <kim@example.com>): "남은 메일"'],
  );
});

test('일정: 다음 쪽까지 읽고, 반복 일정은 한 줄로 합치고, 최근 20건만 넘기며 뺀 수를 알린다', async () => {
  const iso = (ms: number) => new Date(ms).toISOString();
  const ev = (summary: string, at: number, extra: Record<string, unknown> = {}) => ({
    summary,
    created: iso(at - 60 * MIN),
    updated: iso(at),
    start: { dateTime: '2026-12-20T10:00:00+09:00' },
    end: { dateTime: '2026-12-20T11:00:00+09:00' },
    ...extra,
  });
  const first = [
    ...Array.from({ length: 5 }, (_, i) => ev('주간 회의', SINCE + 1 + i, { recurringEventId: 'w' })),
    ...Array.from({ length: 22 }, (_, i) => ev(`일정${i}`, SINCE + 100 + i)),
  ];
  const g = google((u) =>
    u.searchParams.get('pageToken')
      ? Response.json({ items: [ev('내일 치과', T - MIN)] })
      : Response.json({ items: first, nextPageToken: 'p2' }),
  );
  const lines = (await changedEvents(g.deps, SINCE, T, 'Asia/Seoul')).map((i) => i.line);
  assert.equal(g.sent.length, 2, '다음 쪽도 읽는다');
  assert.equal(lines.at(-1), '일정 바뀜: "내일 치과" 2026-12-20T10:00:00+09:00', '가장 최근 변경이 남는다');
  assert.equal(lines.length, 21);
  assert.equal(lines[0], '일정이 더 바뀌었어요(앞의 4건은 생략)');
  assert.ok(!lines.some((l) => l.includes('주간 회의')), '오래된 반복 일정 묶음은 잘린다');

  const h = google(() => Response.json({ items: first.slice(0, 5) }));
  assert.deepEqual(
    (await changedEvents(h.deps, SINCE, T, 'Asia/Seoul')).map((i) => i.line),
    ['일정 바뀜: "주간 회의" 2026-12-20T10:00:00+09:00 (반복 일정, 5개 회차가 바뀜)'],
  );
  // 같은 묶음이라도 몇 건뿐이면 회차마다 따로 둔다(취소와 시각 변경이 섞여도 사라지지 않게).
  const few = google(() =>
    Response.json({
      items: [
        ev('주간 회의', SINCE + 1, { recurringEventId: 'w', status: 'cancelled' }),
        ev('주간 회의', SINCE + 2, { recurringEventId: 'w' }),
      ],
    }),
  );
  assert.deepEqual(
    (await changedEvents(few.deps, SINCE, T, 'Asia/Seoul')).map((i) => i.line),
    [
      '일정 취소됨: "주간 회의" 2026-12-20T10:00:00+09:00',
      '일정 바뀜: "주간 회의" 2026-12-20T10:00:00+09:00',
    ],
  );
});

test('일정: 종일 일정의 끝 날짜는 회원 시간대의 0시로 본다(서울에서 끝난 종일 일정은 뺀다)', async () => {
  assert.equal(zonedMidnight('2026-12-12', 'Asia/Seoul'), Date.UTC(2026, 11, 11, 15));
  assert.equal(zonedMidnight('2026-07-01', 'America/New_York'), Date.UTC(2026, 6, 1, 4));
  const until = Date.UTC(2026, 11, 11, 22); // 서울 12/12 07:00
  const g = google(() =>
    Response.json({
      items: [
        {
          summary: '어제 종일',
          created: new Date(until - 2 * MIN).toISOString(),
          updated: new Date(until - MIN).toISOString(),
          start: { date: '2026-12-11' },
          end: { date: '2026-12-12' },
        },
      ],
    }),
  );
  assert.deepEqual(await changedEvents(g.deps, until - 15 * MIN, until, 'Asia/Seoul'), []);
});

test('권한: 봇 설정에서 읽기 도구를 ask·block으로 둔 서비스는 자동으로 읽지 않는다', async () => {
  assert.deepEqual(autoRead([], 3), { mail: true, calendar: true });
  assert.deepEqual(
    autoRead(
      [
        { name: 'mcp__c3__gmail_search', level: 'ask' },
        { name: 'mcp__c3__calendar_list_events', level: 'review' },
        { name: 'mcp__c4__gmail_search', level: 'block' },
      ],
      3,
    ),
    { mail: false, calendar: true },
  );
  const g = google(() => Response.json({}));
  assert.deepEqual(await googleNews(g.deps, SINCE, T, 'Asia/Seoul', { mail: false, calendar: false }), []);
  assert.equal(g.sent.length, 0);
});

test('일정: 종일 일정 끝은 캘린더 시간대로 보고, 반복 일정 취소는 묶음과 따로 남긴다', async () => {
  const iso = (ms: number) => new Date(ms).toISOString();
  const until = Date.UTC(2026, 11, 11, 22); // 서울 12/12 07:00, 뉴욕 12/11 17:00
  const allDay = {
    summary: '뉴욕 종일',
    created: iso(until - 60 * MIN),
    updated: iso(until - MIN),
    start: { date: '2026-12-11' },
    end: { date: '2026-12-12' },
  };
  const ny = google(() => Response.json({ timeZone: 'America/New_York', items: [allDay] }));
  assert.deepEqual(
    (await changedEvents(ny.deps, until - 15 * MIN, until, 'Asia/Seoul')).map((i) => i.line),
    ['일정 바뀜: "뉴욕 종일" 2026-12-11'],
    '뉴욕에서는 아직 진행 중이라 남는다',
  );
  const ev = (at: number, extra: Record<string, unknown> = {}) => ({
    summary: '주간 회의',
    recurringEventId: 'w',
    created: iso(at - 60 * MIN),
    updated: iso(at),
    start: { dateTime: '2026-12-20T10:00:00+09:00' },
    end: { dateTime: '2026-12-20T11:00:00+09:00' },
    ...extra,
  });
  const g = google(() =>
    Response.json({
      items: [
        ev(SINCE + 1, { status: 'cancelled' }),
        ev(SINCE + 2),
        ev(SINCE + 3),
        ev(SINCE + 4),
        ev(SINCE + 5),
      ],
    }),
  );
  const lines = (await changedEvents(g.deps, SINCE, T, 'Asia/Seoul')).map((i) => i.line);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^일정 취소됨: "주간 회의"/);
  assert.match(lines[1], /\(반복 일정, 4개 회차가 바뀜\)$/);
});

test('일정: 쪽 상한까지 읽고도 더 있으면 마지막으로 읽은 변경 시각을 upTo로 알린다', async () => {
  const iso = (ms: number) => new Date(ms).toISOString();
  let n = 0;
  const g = google(() => {
    n++;
    const at = SINCE + n * 1000;
    return Response.json({
      items: [
        {
          summary: `일정${n}`,
          created: iso(at - 60 * MIN),
          updated: iso(at),
          start: { date: '2026-12-20' },
          end: { date: '2026-12-21' },
        },
      ],
      nextPageToken: `p${n}`,
    });
  });
  const items = await changedEvents(g.deps, SINCE, T, 'Asia/Seoul');
  assert.equal(g.sent.length, 4);
  assert.equal(items[0].line, '일정이 더 바뀌었어요(나머지는 다음 확인에서 이어 읽음)');
  assert.equal(items[0].upTo, SINCE + 4000);
  assert.equal(items.length, 5);
});
