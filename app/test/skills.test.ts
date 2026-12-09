import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Skill } from '../src/features/skills/api.ts';
import {
  botCountText,
  botSkillSummary,
  changedSkill,
  draftOf,
  emptyDraft,
  onFirst,
  saveError,
  toggleBot,
  validateSkill,
} from '../src/features/skills/form.ts';

const skill = (extra: Partial<Skill> = {}): Skill => ({
  id: 1,
  name: '주간 보고',
  description: '한 주 일을 묶을 때',
  body: '1. 훑는다\n2. 묶는다',
  botIds: ['assistant', 'researcher'],
  createdAt: 0,
  updatedAt: 0,
  ...extra,
});

test('새 스킬은 빈 칸으로 시작하고, 봇 화면에서 왔으면 그 봇을 켜 둔다', () => {
  assert.deepEqual(emptyDraft(), { name: '', description: '', body: '', botIds: [] });
  assert.deepEqual(emptyDraft('researcher').botIds, ['researcher']);
});

test('검사: 빈 칸과 상한을 넘는 칸에 오류를 붙이고, 맞으면 앞뒤 공백을 떼고 봇 중복을 없앤다', () => {
  const empty = validateSkill(emptyDraft());
  assert.ok(!empty.ok);
  assert.deepEqual(Object.keys(empty.errors).sort(), ['body', 'description', 'name']);
  const long = validateSkill({ name: '가'.repeat(41), description: '설'.repeat(201), body: '본'.repeat(8001), botIds: [] });
  assert.ok(!long.ok);
  assert.deepEqual(long.errors, { name: '이름은 40자까지예요.', description: '설명은 200자까지예요.', body: '방법은 8000자까지예요.' });
  // 상한은 글자 수로 센다(이모지 한 글자도 하나).
  assert.ok(validateSkill({ name: '😀'.repeat(40), description: '설', body: '본', botIds: [] }).ok);
  const v = validateSkill({ name: ' 주간 보고 ', description: ' 때 ', body: '\n1. 훑는다\n', botIds: ['a', 'b', 'a'] });
  assert.deepEqual(v, { ok: true, input: { name: '주간 보고', description: '때', body: '1. 훑는다', botIds: ['a', 'b'] } });
});

test('고칠 때는 바뀐 항목만 보내고, 봇은 순서가 달라도 같은 봇들이면 보내지 않는다', () => {
  const base = skill();
  assert.deepEqual(changedSkill(base, { ...draftOf(base), botIds: ['researcher', 'assistant'] }), {});
  assert.deepEqual(changedSkill(base, { ...draftOf(base), name: '월간 보고' }), { name: '월간 보고' });
  assert.deepEqual(changedSkill(base, { ...draftOf(base), botIds: ['assistant'] }), { botIds: ['assistant'] });
  assert.deepEqual(changedSkill(base, { ...draftOf(base), botIds: [] }), { botIds: [] });
});

test('서버 오류는 해당 칸에 붙고, 칸이 없는 오류는 화면 아래에 보인다', () => {
  assert.equal(saveError('name_taken', 'x').field, 'name');
  assert.match(saveError('name_taken', 'x').text, /같은 이름의 스킬/);
  assert.deepEqual(saveError('bad_description', '설명 오류'), { field: 'description', text: '설명 오류' });
  assert.deepEqual(saveError('bad_body_text', '본문 오류'), { field: 'body', text: '본문 오류' });
  assert.equal(saveError('bot_skill_limit', 'x').field, 'bots');
  assert.equal(saveError('unknown_bot', 'x').field, 'bots');
  assert.deepEqual(saveError('skill_limit', '50개까지'), { field: null, text: '50개까지' });
});

test('봇 켜기·끄기: 켜면 뒤에 붙이고 끄면 빼며, 이미 그 상태면 같은 목록이다', () => {
  const ids = ['assistant'];
  assert.deepEqual(toggleBot(ids, 'researcher', true), ['assistant', 'researcher']);
  assert.equal(toggleBot(ids, 'assistant', true), ids);
  assert.deepEqual(toggleBot(['assistant', 'researcher'], 'assistant', false), ['researcher']);
  assert.equal(toggleBot(ids, 'researcher', false), ids);
});

test('허브 요약은 그 봇에게 켠 스킬 수, 없으면 없음이다. 목록 줄은 켠 봇 수다', () => {
  const list = [skill({ id: 1 }), skill({ id: 2, botIds: ['assistant'] }), skill({ id: 3, botIds: [] })];
  assert.equal(botSkillSummary(list, 'assistant'), '2개 켜짐');
  assert.equal(botSkillSummary(list, 'researcher'), '1개 켜짐');
  assert.equal(botSkillSummary(list, 'writer'), '없음');
  assert.equal(botSkillSummary([], 'assistant'), '없음');
  assert.equal(botCountText(2), '봇 2개');
  assert.equal(botCountText(0), '켠 봇 없음');
});

test('봇 스킬 화면은 켠 스킬을 먼저, 그 안에서는 받은 순서대로 둔다', () => {
  const list = [skill({ id: 1, botIds: [] }), skill({ id: 2, botIds: ['writer'] }), skill({ id: 3, botIds: [] }), skill({ id: 4, botIds: ['writer'] })];
  assert.deepEqual(onFirst(list, 'writer').map((s) => s.id), [2, 4, 1, 3]);
});
