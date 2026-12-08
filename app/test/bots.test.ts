import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Bot, BotOptions } from '../src/features/bots/api.ts';
import {
  type BotDraft,
  changedFields,
  cloneName,
  cloneNotice,
  draftFromBot,
  draftFromTemplate,
  levelOf,
  saveError,
  toolsOf,
  validateBot,
  validateCloneName,
} from '../src/features/bots/form.ts';
import { ROUTINE_TOOL, TEMPLATES } from '../src/features/bots/templates.ts';

const options: BotOptions = {
  tools: [
    { name: 'WebSearch', label: '웹 검색', summary: '', default: 'always', floor: 'always' },
    { name: 'WebFetch', label: '웹 페이지 읽기', summary: '', default: 'always', floor: 'always' },
    { name: 'Write', label: '파일 쓰기', summary: '', default: 'ask', floor: 'review' },
    { name: ROUTINE_TOOL.list, label: '예약 보기', summary: '', default: 'review', floor: 'review' },
    { name: ROUTINE_TOOL.create, label: '예약 만들기', summary: '', default: 'ask', floor: 'ask' },
    { name: ROUTINE_TOOL.update, label: '예약 고치기', summary: '', default: 'ask', floor: 'ask' },
    { name: ROUTINE_TOOL.delete, label: '예약 지우기', summary: '', default: 'ask', floor: 'ask' },
  ],
  models: [
    { id: 'haiku', label: '빠름', summary: '' },
    { id: 'sonnet', label: '기본', summary: '' },
    { id: 'opus', label: '깊게', summary: '' },
  ],
};
const bot = (extra: Partial<Bot> = {}): Bot => ({
  id: 'researcher',
  name: '리서처',
  title: '조사',
  description: '웹에서 자료를 찾는다.',
  systemPrompt: '너는 조사 담당이다.',
  tools: [
    { name: 'WebSearch', level: 'always' },
    { name: 'WebFetch', level: 'always' },
  ],
  model: 'sonnet',
  builtin: true,
  createdAt: 0,
  updatedAt: 0,
  ...extra,
});
const draft = (extra: Partial<BotDraft> = {}): BotDraft => ({ ...draftFromBot(bot()), ...extra });
const levels = (d: BotDraft) => Object.fromEntries(toolsOf(d, options).map((g) => [g.name, g.level]));

test('템플릿마다 그대로 만들 수 있고, 빈 봇만 이름·역할·설명을 채워야 한다', () => {
  for (const t of TEMPLATES) {
    const v = validateBot(draftFromTemplate(t), options, false);
    if (t.key === 'blank') {
      assert.equal(v.ok, false);
      assert.deepEqual(Object.keys(v.ok ? {} : v.errors).sort(), ['description', 'name', 'title']);
    } else {
      assert.ok(v.ok, t.key);
      assert.equal(v.input.model, 'sonnet');
    }
  }
});

test('일정 템플릿은 웹 도구를 끄고 예약 도구만 쓰며, 취업 템플릿은 웹 검색과 예약을 함께 쓴다', () => {
  const byKey = (k: string) => draftFromTemplate(TEMPLATES.find((t) => t.key === k)!);
  const schedule = levels(byKey('schedule'));
  assert.equal(schedule.WebSearch, 'block');
  assert.equal(schedule[ROUTINE_TOOL.create], 'ask');
  const jobs = levels(byKey('jobs'));
  assert.equal(jobs.WebSearch, 'always');
  assert.equal(jobs[ROUTINE_TOOL.list], 'review');
  assert.equal(jobs.Write, 'block');
});

test('적지 않은 도구는 꺼져 있고, 예약 도구는 서버 기본 단계로 보인다', () => {
  const d = draft();
  const find = (name: string) => options.tools.find((o) => o.name === name)!;
  assert.equal(levelOf(d, find('Write')), 'block');
  assert.equal(levelOf(d, find(ROUTINE_TOOL.list)), 'review');
  assert.equal(levelOf(d, find(ROUTINE_TOOL.delete)), 'ask');
  // 보낼 때는 고를 수 있는 도구를 모두 적는다.
  assert.equal(toolsOf(d, options).length, options.tools.length);
});

test('이름·역할·설명은 공백만으로 둘 수 없고 길이 상한이 있다', () => {
  const v = validateBot(draft({ name: '   ', title: '가'.repeat(21), description: '\n' }), options, true);
  assert.equal(v.ok, false);
  assert.deepEqual(v.ok ? {} : v.errors, {
    name: '이름을 적어 주세요.',
    title: '역할은 20자까지예요.',
    description: '설명을 적어 주세요.',
  });
  const ok = validateBot(draft({ name: ' 조사봇 ', title: '가'.repeat(20) }), options, true);
  assert.ok(ok.ok);
  assert.equal(ok.input.name, '조사봇');
});

test('지침은 만들 때 비우면 보내지 않고(서버 기본 지침), 고칠 때는 비울 수 없다', () => {
  const created = validateBot(draft({ systemPrompt: '  ' }), options, false);
  assert.ok(created.ok);
  assert.equal('systemPrompt' in created.input, false);
  const edited = validateBot(draft({ systemPrompt: '  ' }), options, true);
  assert.deepEqual(edited.ok ? {} : edited.errors, { systemPrompt: '지침을 적어 주세요.' });
});

test('도구 단계가 floor보다 느슨하면 막는다', () => {
  const v = validateBot(draft({ tools: { [ROUTINE_TOOL.create]: 'review' } }), options, true);
  assert.deepEqual(v.ok ? {} : v.errors, { tools: "'예약 만들기' 도구는 '내 승인'보다 느슨하게 둘 수 없어요." });
  assert.ok(validateBot(draft({ tools: { Write: 'review', [ROUTINE_TOOL.create]: 'block' } }), options, true).ok);
});

test('만들 때는 고를 수 있는 모델만, 고칠 때는 저장된 모델을 그대로 둘 수 있다', () => {
  assert.deepEqual(validateBot(draft({ model: 'gpt' }), options, false).ok, false);
  assert.ok(validateBot(draft({ model: 'claude-sonnet-x' }), options, true).ok);
});

test('저장된 봇을 그대로 저장하면 바뀐 항목이 없고, 고친 칸만 보낸다', () => {
  const b = bot();
  const same = validateBot(draftFromBot(b), options, true);
  assert.ok(same.ok);
  assert.deepEqual(changedFields(b, same.input, options), {});
  const next = validateBot({ ...draftFromBot(b), name: '조사봇', tools: { ...draftFromBot(b).tools, Write: 'ask' } }, options, true);
  assert.ok(next.ok);
  const patch = changedFields(b, next.input, options);
  assert.deepEqual(Object.keys(patch).sort(), ['name', 'tools']);
  assert.equal(patch.tools?.find((g) => g.name === 'Write')?.level, 'ask');
});

test('서버 오류는 알맞은 칸에 붙는다', () => {
  assert.equal(saveError('exists', 'x').field, 'name');
  assert.deepEqual(saveError('below_floor', '느슨해요'), { field: 'tools', text: '느슨해요' });
  assert.deepEqual(saveError('missing', 'title가 필요해요.'), { field: null, text: 'title가 필요해요.' });
});

test('복제 이름은 "<이름> 사본"이고 길면 앞 이름을 줄이며, 안내는 옮긴 예약 수를 말한다', () => {
  assert.equal(cloneName('리서처'), '리서처 사본');
  const long = cloneName('가'.repeat(30));
  assert.equal([...long].length, 20);
  assert.equal(validateCloneName(long), null);
  assert.equal(validateCloneName('  '), '새 봇 이름을 적어 주세요.');
  assert.equal(validateCloneName('가'.repeat(21)), '이름은 20자까지예요.');
  assert.equal(cloneNotice(2), '복제했어요. 예약 2개는 꺼진 채로 옮겼어요. 대화와 기억은 옮기지 않았어요.');
  assert.equal(cloneNotice(0), '복제했어요. 대화와 기억은 옮기지 않았어요.');
});
