import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CALENDAR_API, GMAIL_API, type GoogleDeps } from '../src/adapters/google/api.ts';
import { changedEvents, googleNews, newMail } from '../src/modules/connections/news.ts';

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
