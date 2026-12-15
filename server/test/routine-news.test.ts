import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { MIGRATIONS, openDb } from '../src/infra/db.ts';
import { Store } from '../src/modules/messages/store.ts';
import { collectNews, MAX_NEWS, newsText } from '../src/modules/routines/news.ts';

const SEOUL = 'Asia/Seoul';
const T = Date.UTC(2026, 11, 8, 3);

function setup() {
  const db = openDb(':memory:');
  for (const e of ['a@example.invalid', 'b@example.invalid'])
    db.prepare("INSERT INTO users(email, name, password_hash, created_at) VALUES (?, 'x', 'h', 0)").run(e);
  db.exec(`INSERT INTO bots(user_id, id, name, title, description, system_prompt, tools, model, created_at, updated_at)
           VALUES (1, 'researcher', '리서처', 't', 'd', 's', '[]', 'm', 0, 0)`);
  const news = (since = T - 100, until = T + 100, skip = 0) =>
    collectNews(db, 1, since, until, SEOUL, skip).map((n) => n.line);
  return { db, store: new Store(db, 1), news };
}

test('collectNews: 대화·작업 보고는 넣고 예약이 남긴 글은 빼며, 봇 이름을 쓰고 시각 순으로 준다', () => {
  const { store, news } = setup();
  store.addMessage('assistant', '조사 끝났어요', 'researcher', T + 2, 'chat');
  store.addMessage('user', '다음 주에\n이력서 고쳐야지', 'assistant', T + 1, 'chat');
  store.addMessage('assistant', 'PR 만들었어요', 'dev', T + 3, 'job');
  store.addMessage('user', '예약 지시', 'assistant', T + 4, 'routine');
  store.addMessage('assistant', '웹훅 답', 'assistant', T + 5, 'webhook');
  const lines = news();
  assert.equal(lines.length, 3);
  assert.match(lines[0], /사용자 → assistant: 다음 주에 이력서 고쳐야지$/);
  assert.match(lines[1], /리서처: 조사 끝났어요$/);
  assert.match(lines[2], /dev\(개발 작업 보고\): PR 만들었어요$/);
});

test('collectNews: 창(since < 시각 <= until) 밖과 다른 회원의 소식은 넣지 않는다', () => {
  const { db, store, news } = setup();
  store.addMessage('user', '경계 앞', 'assistant', T - 100, 'chat');
  store.addMessage('user', '경계 끝', 'assistant', T + 100, 'chat');
  store.addMessage('user', '창 밖', 'assistant', T + 101, 'chat');
  new Store(db, 2).addMessage('user', '남의 말', 'assistant', T, 'chat');
  assert.deepEqual(
    news().map((l) => l.split(': ')[1]),
    ['경계 끝'],
  );
});

test('collectNews: 단톡방, 끝나거나 실패한 맡긴 일, 실패한 답, 기다리는 승인, 다른 예약의 실패를 넣는다', () => {
  const { db, news } = setup();
  db.exec(`INSERT INTO rooms(id, user_id, name, created_at, updated_at) VALUES (1, 1, '팀', 0, 0);
    INSERT INTO room_messages(room_id, seq, role, bot_id, text, created_at) VALUES
      (1, 1, 'user', NULL, '다들 의견?', ${T}), (1, 2, 'bot', 'researcher', '좋아요', ${T}), (1, 3, 'system', NULL, '안내', ${T});
    INSERT INTO tasks(user_id, bot_id, from_bot_id, title, input, status, created_at, updated_at) VALUES
      (1, 'researcher', 'assistant', '공고 찾기', 'i', 'done', 0, ${T}),
      (1, 'researcher', 'assistant', '마감 확인', 'i', 'done', 0, ${T}), (1, 'researcher', 'assistant', '돌던 일', 'i', 'running', 0, ${T});
    INSERT INTO runs(user_id, bot_id, status, user_message_id, error, source, created_at, updated_at) VALUES
      (1, 'researcher', 'failed', 1, '시간 초과', 'chat', 0, ${T}), (1, 'assistant', 'failed', 1, '예약 실패', 'routine', 0, ${T});
    INSERT INTO approvals(user_id, run_id, bot_id, tool, input, reason, status, created_at, expires_at) VALUES
      (1, 1, 'researcher', 'Write', '{}', 'r', 'pending', ${T}, ${T + 1000}), (1, 1, 'researcher', 'Edit', '{}', 'r', 'approved', ${T}, 0);
    INSERT INTO routines(id, user_id, bot_id, name, instruction, schedule, created_at, updated_at) VALUES
      (1, 1, 'assistant', '브리핑', 'i', '{}', 0, 0), (2, 1, 'assistant', '자기', 'i', '{}', 0, 0);
    INSERT INTO routine_runs(routine_id, status, note, created_at, ended_at) VALUES
      (1, 'failed', '봇이 없어요', ${T}, NULL), (2, 'failed', '자기 실패', ${T}, NULL), (1, 'silent', '조용', ${T}, NULL),
      (1, 'failed', '오래 돌다 실패', ${T - 1000}, ${T}), (1, 'failed', '창 뒤에 끝남', ${T}, ${T + 1000});
    UPDATE tasks SET result = '오늘 18시 마감인 공고가 있어요' WHERE title = '마감 확인';`);
  const text = news(T - 100, T + 100, 2).join('\n');
  for (const s of [
    '단톡방 "팀" 사용자: 다들 의견?',
    '단톡방 "팀" 리서처: 좋아요',
    'assistant가 리서처에게 맡긴 일 "공고 찾기": 끝남',
    '리서처의 답이 실패함: 시간 초과',
    '리서처가 Write 승인을 기다림',
    '예약 "브리핑" 실패: 봇이 없어요',
    '예약 "브리핑" 실패: 오래 돌다 실패',
    '맡긴 일 "마감 확인": 끝남 — 오늘 18시 마감인 공고가 있어요',
  ])
    assert.ok(text.includes(s), s);
  for (const s of ['안내', '돌던 일', '예약 실패', 'Edit', '자기 실패', '조용'])
    assert.ok(!text.includes(s), s);
});

test('newsText: 많으면 가장 최근 MAX_NEWS개만 넣고 앞의 수를 적는다. 없으면 빈 글', () => {
  const items = Array.from({ length: MAX_NEWS + 3 }, (_, i) => ({ at: i, line: `- ${i}` }));
  const lines = newsText(items).split('\n');
  assert.equal(lines.length, MAX_NEWS + 1);
  assert.deepEqual(
    [lines[0], lines[1], lines.at(-1)],
    ['- (앞의 소식 3개는 생략)', '- 3', `- ${MAX_NEWS + 2}`],
  );
  assert.equal(newsText([]), '');
});

test('마이그레이션 21: 예전 상한 값(0 포함)과 상관없이 루틴은 그대로 두고 상한 열만 지운다', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-mig21-'));
  const old = openDb(dir, MIGRATIONS.slice(0, 20));
  old.exec(`INSERT INTO users(id, email, name, password_hash, created_at) VALUES
      (1, 'a@example.invalid', 'a', 'h', 0), (2, 'b@example.invalid', 'b', 'h', 0);
    INSERT INTO user_settings(user_id, quiet_start, quiet_end, daily_proactive_max) VALUES (1, '23:00', '08:00', 0), (2, '23:00', '08:00', 3);
    INSERT INTO routines(user_id, bot_id, name, instruction, schedule, enabled, next_run_at, created_at, updated_at) VALUES
      (1, 'assistant', 'x', 'i', '{}', 1, 5, 0, 0), (2, 'assistant', 'y', 'i', '{}', 1, 5, 0, 0);`);
  old.close();
  const db = openDb(dir);
  assert.deepEqual(
    (
      db
        .prepare('SELECT user_id AS u, enabled AS e, next_run_at AS n FROM routines ORDER BY user_id')
        .all() as object[]
    ).map((r) => ({ ...r })),
    [
      { u: 1, e: 1, n: 5 },
      { u: 2, e: 1, n: 5 },
    ],
  );
  assert.ok(
    !(db.prepare('PRAGMA table_info(user_settings)').all() as { name: string }[]).some(
      (c) => c.name === 'daily_proactive_max',
    ),
  );
  db.close();
});

test('collectNews: 종류마다 끝난 때로 가장 최근 것을 고른다(먼저 시작해 나중에 실패한 예약이 빠지지 않는다)', () => {
  const { db, news } = setup();
  db.exec(
    "INSERT INTO routines(id, user_id, bot_id, name, instruction, schedule, created_at, updated_at) VALUES (1, 1, 'assistant', '브리핑', 'i', '{}', 0, 0)",
  );
  // 먼저 시작해 가장 늦게 실패한 기록(id 1) 뒤에, 나중에 시작해 일찍 실패한 기록이 MAX_NEWS개 있다.
  const add = db.prepare(
    "INSERT INTO routine_runs(routine_id, status, note, created_at, ended_at) VALUES (1, 'failed', ?, ?, ?)",
  );
  add.run('가장 늦게 실패', T - 50, T + 50);
  for (let i = 0; i < MAX_NEWS; i++) add.run(`일찍 실패 ${i}`, T - 10, T - 5);
  assert.ok(news().some((l) => l.includes('가장 늦게 실패')));
});
