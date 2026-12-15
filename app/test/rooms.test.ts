import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Room, RoomMessage } from '../src/features/rooms/api.ts';
import {
  defaultRoomName,
  MAX_MEMBERS,
  membersNotice,
  ONE_LEFT,
  pickedText,
  renameRoom,
  toggleMember,
  validateRoom,
  withMembers,
  withoutMember,
} from '../src/features/rooms/form.ts';
import { insertMention, mentionCandidates, mentionQuery, mentionSpans } from '../src/features/rooms/mention.ts';
import { answeringFromRuns, answeringNames, applyRunEvent, mergeMessages, previewText, roomMessageOf, sortRooms } from '../src/features/rooms/state.ts';
import { type ChatAction, initialChatState, isBusy, reduce } from '../src/features/chat/state.ts';

const msg = (seq: number, extra: Partial<RoomMessage> = {}): RoomMessage => ({
  roomId: 1,
  seq,
  role: 'bot',
  botId: 'researcher',
  text: `m${seq}`,
  replyTo: null,
  runId: null,
  createdAt: seq,
  ...extra,
});
const members = [
  { id: 'assistant', name: '비서' },
  { id: 'writer', name: '작가' },
  { id: 'writer2', name: '작가2' },
  { id: 'researcher', name: '리서처' },
];

test('멘션 검색어는 커서 바로 앞의 @부터 읽고, 빈칸을 지나거나 메일 주소면 없다', () => {
  assert.deepEqual(mentionQuery('안녕 @리서', 6), { start: 3, query: '리서' });
  assert.deepEqual(mentionQuery('@', 1), { start: 0, query: '' });
  // 커서가 가운데 있으면 커서 앞까지만 본다.
  assert.deepEqual(mentionQuery('@리서처 고마워', 2), { start: 0, query: '리' });
  assert.equal(mentionQuery('@리서처 고마워', 8), null);
  assert.equal(mentionQuery('mail a@b', 8), null);
  assert.equal(mentionQuery('그냥 글', 4), null);
});

test('멘션 후보는 이름이나 id 앞부분으로 거르고, 고르면 @이름 뒤에 빈칸 하나를 두고 커서를 옮긴다', () => {
  assert.deepEqual(mentionCandidates(members, '작').map((m) => m.id), ['writer', 'writer2']);
  assert.deepEqual(mentionCandidates(members, 'RES').map((m) => m.id), ['researcher']);
  assert.equal(mentionCandidates(members, '').length, 4);
  assert.deepEqual(insertMention('안녕 @리', 3, 5, '리서처'), { text: '안녕 @리서처 ', cursor: 8 });
  // 가운데에서 고르면 뒤 글을 남기고, 이미 있는 빈칸은 하나만 둔다.
  assert.deepEqual(insertMention('@작 정리해 줘', 0, 2, '작가2'), { text: '@작가2 정리해 줘', cursor: 5 });
});

test('동명이인이거나 이름이 다른 봇의 id와 겹치면 선택한 봇의 id를 넣는다', () => {
  const bots = [...members, { id: 'copy', name: '작가' }, { id: 'other', name: 'WRITER' }];
  const [first, , copy] = mentionCandidates(bots, '작');
  assert.equal(first.mention, 'writer');
  assert.equal(insertMention('@작', 0, 2, copy.mention).text, '@copy ');
  assert.equal(mentionCandidates(bots, 'co')[0].mention, 'copy');
  assert.equal(mentionCandidates(bots, 'ot')[0].mention, 'other');
  assert.equal(mentionCandidates(bots, '리')[0].mention, '리서처');
});

test('동명 봇의 id 뒤에 이어진 질문은 멘션으로 강조하지 않는다', () => {
  const bots = ['ai-2', 'ai'].map((id) => ({ id, name: 'AI 요약' }));
  for (const order of [bots, bots.toReversed()]) {
    for (const m of mentionCandidates(order, 'ai')) {
      const { text } = insertMention('@ai 요약해 줘', 0, 3, m.mention);
      assert.deepEqual(mentionSpans(text, order), [
        { text: `@${m.id}`, mention: true },
        { text: ' 요약해 줘', mention: false },
      ]);
    }
  }
});

test('이름이 다른 id로 시작하거나 더 긴 이름의 첫 단어면 id로 부른다', () => {
  const bots = [{ id: 'ai', name: '분석' }, { id: 'copy', name: 'AI 요약' }, { id: 'memo', name: '분석 메모' }];
  assert.deepEqual(mentionCandidates(bots, '').map((m) => m.mention), ['ai', 'copy', '분석 메모']);
});

test('직접 입력한 고유 이름과 자기 id로 시작하는 이름은 끝까지 강조한다', () => {
  const bots = [...members, { id: 'writer-pro', name: 'Writer Pro' }, { id: 'ai', name: 'AI 요약' }];
  const ai = mentionCandidates(bots, 'ai')[0];
  const typed = insertMention('@ai', 0, 3, ai.mention, bots).text;
  assert.equal(typed, '@AI 요약 ');
  assert.deepEqual(mentionSpans(`@Writer Pro 다듬고 ${typed}해 줘`, bots), [
    { text: '@Writer Pro', mention: true },
    { text: ' 다듬고 ', mention: false },
    { text: '@AI 요약', mention: true },
    { text: ' 해 줘', mention: false },
  ]);
});

test('선택한 id 뒤의 질문이 다른 고유 이름을 완성할 수 있으면 대괄호로 구분한다', () => {
  const bots = [...members, { id: 'copy', name: '작가' }, { id: 'writer-pro', name: 'Writer Pro' }];
  const [picked] = mentionCandidates(bots, 'writer');
  const brackets = [...bots, { id: 'alias', name: '[writer] 봇' }];
  assert.equal(mentionCandidates(brackets, '[')[0].mention, 'alias');
  const selected = insertMention('@w Pro 다듬어 줘', 0, 2, picked.mention, bots);
  assert.deepEqual(selected, { text: '@[writer] Pro 다듬어 줘', cursor: 10 });
  assert.deepEqual(mentionSpans(selected.text, bots), [
    { text: '@[writer]', mention: true },
    { text: ' Pro 다듬어 줘', mention: false },
  ]);
});

test('말풍선 멘션은 조사를 빼고 가장 긴 이름을 강조한다', () => {
  assert.deepEqual(mentionSpans('@리서처가 찾고 @작가2는 써 줘', members), [
    { text: '@리서처', mention: true },
    { text: '가 찾고 ', mention: false },
    { text: '@작가2', mention: true },
    { text: '는 써 줘', mention: false },
  ]);
  assert.deepEqual(mentionSpans('메일 a@b @writer', members), [
    { text: '메일 a@b ', mention: false },
    { text: '@writer', mention: true },
  ]);
  assert.deepEqual(mentionSpans('@없는봇', members), [{ text: '@없는봇', mention: false }]);
  assert.deepEqual(mentionSpans('contact@writer.io', members), [{ text: 'contact@writer.io', mention: false }]);
});

test('방 메시지는 seq로 합쳐 중복 없이 순서대로 남고, 같은 seq는 나중 것이 이긴다', () => {
  const merged = mergeMessages([msg(3), msg(1)], [msg(2), msg(3, { text: '새 글' })]);
  assert.deepEqual(merged.map((m) => m.seq), [1, 2, 3]);
  assert.equal(merged[2].text, '새 글');
  assert.equal(roomMessageOf('room_message', { roomId: 1, message: msg(4) })?.seq, 4);
  assert.equal(roomMessageOf('text', { roomId: 1, message: msg(4) }), null);
  assert.equal(roomMessageOf('room_message', { roomId: 1 }), null);
});

test('답하는 봇은 이 방의 run 이벤트로 넣고 끝나면 빼며, 다른 방·1:1 실행은 무시한다', () => {
  const run = (id: number, status: string, roomId: number | null = 1, botId = 'researcher') => ({ botId, runId: id, run: { id, botId, status, roomId } });
  let a = applyRunEvent({}, 1, 'run', run(7, 'queued'));
  a = applyRunEvent(a, 1, 'run', run(8, 'running', 1, 'writer'));
  assert.equal(applyRunEvent(a, 1, 'run', run(9, 'running', 2)), a);
  assert.equal(applyRunEvent(a, 1, 'run', run(9, 'running', null)), a);
  assert.equal(applyRunEvent(a, 1, 'text', { botId: 'researcher', runId: 7, text: '글' }), a);
  assert.deepEqual(answeringNames(a, (id) => ({ researcher: '리서처', writer: '작가' })[id] ?? id), ['리서처', '작가']);
  assert.deepEqual(applyRunEvent(a, 1, 'run', run(7, 'done')), { 8: 'writer' });
  assert.deepEqual(answeringFromRuns([{ id: 3, botId: 'writer', status: 'running', roomId: 1 }, { id: 4, botId: 'assistant', status: 'running' }], 1), { 3: 'writer' });
});

test('기본 방 이름은 고른 봇 이름을 잇고, 40자를 넘으면 잘라 …을 붙인다', () => {
  assert.equal(defaultRoomName(['비서', '리서처']), '비서, 리서처');
  const long = defaultRoomName(['아주아주긴이름의봇하나', '아주아주긴이름의봇둘', '아주아주긴이름의봇셋', '아주아주긴이름의봇넷']);
  assert.equal([...long].length <= 40 && [...long].length > 30, true);
  assert.ok(long.endsWith('…'));
});

test('멤버 고르기는 넣고 빼며 8명에서 멈추고, 고른 수 안내가 바뀐다', () => {
  let ids: string[] = [];
  for (let i = 0; i < 10; i++) ids = toggleMember(ids, `b${i}`);
  assert.equal(ids.length, MAX_MEMBERS);
  assert.deepEqual(toggleMember(ids, 'b0').includes('b0'), false);
  assert.equal(pickedText(1, 2), '1명 골랐어요. 2명 이상 골라 주세요.');
  assert.equal(pickedText(3, 2), '3명 골랐어요. 최대 8명');
  assert.equal(pickedText(8, 2), '8명까지 넣을 수 있어요.');
});

test('방 폼: 빈 이름은 기본 이름을 쓰고, 이름 길이와 멤버 수 하한·상한을 검사한다', () => {
  assert.deepEqual(validateRoom({ name: '  ', botIds: ['a', 'b'] }, { min: 2, fallback: 'A, B' }), { ok: true, input: { name: 'A, B', botIds: ['a', 'b'] } });
  assert.deepEqual(validateRoom({ name: ' 팀 ', botIds: ['a'] }, { min: 2 }), { ok: false, errors: { members: '봇을 2명 이상 골라 주세요.' } });
  assert.deepEqual(validateRoom({ name: '', botIds: ['a'] }, { min: 1 }), { ok: false, errors: { name: '방 이름을 적어 주세요.' } });
  const r = validateRoom({ name: '가'.repeat(41), botIds: Array.from({ length: 9 }, (_, i) => `b${i}`) }, { min: 1 });
  assert.deepEqual(r, { ok: false, errors: { name: '방 이름은 40자까지 쓸 수 있어요.', members: '봇은 8명까지 넣을 수 있어요.' } });
});

test('방 목록은 최근 메시지 순이고, 한 줄 미리보기는 말한 사람을 붙인다', () => {
  const room = (id: number, createdAt: number): Room => ({ id, name: `방${id}`, botIds: ['assistant'], lastSeq: 0, createdAt, updatedAt: createdAt });
  const sorted = sortRooms([
    { room: room(1, 10), last: msg(1, { createdAt: 50 }) },
    { room: room(2, 30), last: null },
    { room: room(3, 20), last: msg(1, { createdAt: 90 }) },
  ]);
  assert.deepEqual(sorted.map((r) => r.room.id), [3, 1, 2]);
  const name = (id: string) => (id === 'researcher' ? '리서처' : id);
  assert.equal(previewText(msg(1, { text: '찾았어요\n두 줄' }), name), '리서처: 찾았어요 두 줄');
  assert.equal(previewText(msg(1, { role: 'user', botId: null, text: '안녕' }), name), '나: 안녕');
  assert.equal(previewText(msg(1, { role: 'system', botId: null, text: '멈췄어요' }), name), '멈췄어요');
});

test('단톡방 실행의 글 조각·오류는 1:1 대화에 들어가지 않고, /v1/runs의 방 실행도 걸러진다', () => {
  const ev = (name: string, data: unknown): ChatAction => ({ type: 'event', name, data });
  const s = [
    ev('run', { botId: 'researcher', runId: 5, run: { id: 5, botId: 'researcher', status: 'running', roomId: 1 } }),
    ev('text', { botId: 'researcher', runId: 5, text: '방 답' }),
    ev('error', { botId: 'researcher', runId: 5, message: '실패' }),
  ].reduce(reduce, initialChatState);
  assert.equal(isBusy(s.threads.researcher), false);
  assert.equal(s.threads.researcher?.error ?? null, null);
  const done = reduce(s, ev('run', { botId: 'researcher', runId: 5, run: { id: 5, botId: 'researcher', status: 'done', roomId: 1 } }));
  assert.deepEqual(done.roomRuns, []);
  const runs = reduce(initialChatState, {
    type: 'runs',
    epoch: 0,
    runs: [
      { id: 6, botId: 'writer', status: 'running', roomId: 2 },
      { id: 7, botId: 'writer', status: 'running', roomId: null },
    ],
  });
  assert.deepEqual(Object.keys(runs.threads.writer.live), ['7']);
  assert.deepEqual(runs.roomRuns, [6]);
  assert.equal(isBusy(reduce(runs, ev('text', { botId: 'writer', runId: 6, text: 'x' })).threads.writer), true);
  assert.equal(reduce(runs, ev('text', { botId: 'writer', runId: 6, text: 'x' })).threads.writer.live[6], undefined);
  const early = [ev('text', { botId: 'writer', runId: 9, roomId: 3, text: '방 답' }), ev('error', { botId: 'writer', runId: 9, roomId: 3, message: '실패' })].reduce(reduce, initialChatState);
  assert.equal(early.threads.writer?.error ?? null, null);
  assert.equal(isBusy(early.threads.writer), false);
});

test('방 이름 고치기: 빈 이름·40자 넘음은 오류, 앞뒤 빈칸을 뺀 이름이 같으면 보낼 것이 없다', () => {
  assert.deepEqual(renameRoom('   ', '팀'), { ok: false, error: '방 이름을 적어 주세요.' });
  assert.deepEqual(renameRoom('가'.repeat(41), '팀'), { ok: false, error: '방 이름은 40자까지 쓸 수 있어요.' });
  assert.deepEqual(renameRoom(' 팀 ', '팀'), { ok: true, name: null });
  assert.deepEqual(renameRoom(' 새 팀 ', '팀'), { ok: true, name: '새 팀' });
});

test('멤버 빼기는 남은 순서를 지키고, 한 명만 남으면 까닭과 함께 막으며, 멤버가 아니면 보낼 것이 없다', () => {
  assert.deepEqual(withoutMember(['a', 'b', 'c'], 'b'), { ok: true, botIds: ['a', 'c'] });
  assert.deepEqual(withoutMember(['a'], 'a'), { ok: false, error: ONE_LEFT });
  assert.deepEqual(withoutMember(['a', 'b'], 'z'), { ok: true, botIds: null });
});

test('멤버 추가는 지금 멤버 뒤에 고른 순서대로 붙이고, 겹치면 건너뛰고 8명에서 멈추며, 새 봇이 없으면 null', () => {
  assert.deepEqual(withMembers(['a', 'b'], ['d', 'c', 'a']), ['a', 'b', 'd', 'c']);
  assert.equal(withMembers(['a', 'b'], ['b']), null);
  assert.equal(withMembers(['a'], []), null);
  const seven = Array.from({ length: 7 }, (_, i) => `b${i}`);
  assert.deepEqual(withMembers(seven, ['x', 'y']), [...seven, 'x']);
  assert.equal(withMembers([...seven, 'x'], ['y']), null);
});

test('멤버 안내는 한 명이면 빼기를, 8명이면 추가를 막는 까닭을 말한다', () => {
  assert.equal(membersNotice(1), ONE_LEFT);
  assert.equal(membersNotice(3), '3명이에요. 최대 8명까지 넣을 수 있어요.');
  assert.equal(membersNotice(MAX_MEMBERS), '8명이 다 찼어요. 봇을 더 넣으려면 먼저 빼 주세요.');
});
