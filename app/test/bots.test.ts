import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Bot, BotOptions } from '../src/features/bots/api.ts';
import {
  applyMode,
  changedFields,
  checkText,
  cloneName,
  cloneNotice,
  grantsOf,
  levelsOf,
  newBotInput,
  routineSummary,
  saveError,
  toolMode,
  toolsError,
  usedTools,
  validateCloneName,
} from '../src/features/bots/form.ts';
import { ROUTINE_TOOL, TEMPLATES } from '../src/features/bots/templates.ts';

const options: BotOptions = {
  tools: [
    { name: 'WebSearch', label: '웹 검색', summary: '', default: 'always', floor: 'always' },
    { name: 'WebFetch', label: '웹 페이지 읽기', summary: '', default: 'always', floor: 'always' },
    { name: 'Read', label: '파일 읽기', summary: '', default: 'always', floor: 'always' },
    { name: 'Grep', label: '파일 내용 찾기', summary: '', default: 'always', floor: 'always' },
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
const byKey = (k: string) => TEMPLATES.find((t) => t.key === k)!;
const levels = (b: Bot) => levelsOf(b.tools, options);

test('새 봇은 고른 템플릿 그대로에 이름만 받고, 이름을 비우면 템플릿 이름을 쓴다', () => {
  for (const t of TEMPLATES) {
    const v = newBotInput(t, '  ');
    assert.ok(v.ok, t.key);
    assert.equal(v.input.name, t.name);
    assert.ok(v.input.title && v.input.description && v.input.systemPrompt, t.key);
    assert.equal(v.input.model, 'sonnet');
  }
  const named = newBotInput(byKey('jobs'), ' 공고봇 ');
  assert.ok(named.ok);
  assert.equal(named.input.name, '공고봇');
  assert.equal(named.input.title, '채용 공고');
  assert.deepEqual(newBotInput(byKey('blank'), '가'.repeat(21)), { ok: false, error: '이름은 20자까지예요.' });
});

test('일정 템플릿은 예약 도구만, 취업 템플릿은 웹 검색과 예약을 함께 보낸다', () => {
  const sent = (k: string) => {
    const v = newBotInput(byKey(k), '');
    return v.ok ? Object.fromEntries(v.input.tools.map((g) => [g.name, g.level])) : {};
  };
  assert.equal(sent('schedule').WebSearch, undefined);
  assert.equal(sent('schedule')[ROUTINE_TOOL.create], 'review');
  assert.equal(sent('schedule')[ROUTINE_TOOL.delete], 'ask');
  assert.equal(sent('jobs').WebSearch, 'always');
  assert.equal(sent('jobs')[ROUTINE_TOOL.list], 'review');
  // 서버 첫 인사가 설명을 따옴표로 인용하고 "일을 맡을게요"로 잇는다.
  assert.equal(byKey('blank').description, '대화에서 함께 정할');
});

test('적지 않은 도구는 꺼져 있고, 예약 도구는 서버 기본 단계로 보이며, 보낼 때는 모두 적는다', () => {
  const l = levels(bot());
  assert.equal(l.Write, 'block');
  assert.equal(l[ROUTINE_TOOL.list], 'review');
  assert.equal(l[ROUTINE_TOOL.delete], 'ask');
  assert.equal(grantsOf(l, options).length, options.tools.length);
});

test('도구 화면 저장은 연결 도구(mcp__c…) 단계를 지우지 않고, 그것만 있으면 바뀐 것으로 보지 않는다', () => {
  const b = bot({ tools: [...bot().tools, { name: 'mcp__c3__list_issues', level: 'block' }] });
  const sent = grantsOf(levels(b), options, b.tools);
  assert.deepEqual(sent.at(-1), { name: 'mcp__c3__list_issues', level: 'block' });
  assert.deepEqual(changedFields(b, { tools: sent }, options), {});
});

test('스킬 도구도 서버가 기본 단계로 열어 두므로, 적지 않았으면 기본 단계로 보인다', () => {
  const withSkills: BotOptions = {
    ...options,
    tools: [
      ...options.tools,
      { name: 'mcp__skills__skill_read', label: '스킬 읽기', summary: '', default: 'always', floor: 'always' },
      { name: 'mcp__skills__skill_save', label: '스킬 저장', summary: '', default: 'ask', floor: 'ask' },
    ],
  };
  const l = levelsOf(bot().tools, withSkills);
  assert.equal(l.mcp__skills__skill_read, 'always');
  assert.equal(l.mcp__skills__skill_save, 'ask');
  assert.equal(levelsOf([{ name: 'mcp__skills__skill_save', level: 'block' }], withSkills).mcp__skills__skill_save, 'block');
});

test('봇 브라우저 도구도 서버가 모든 봇에 기본 단계로 열어 두므로, 적지 않았으면 기본 단계로 보이고 끔으로 적으면 꺼진다', () => {
  const withBrowser: BotOptions = {
    ...options,
    tools: [
      ...options.tools,
      { name: 'mcp__browser__browser_read', label: '브라우저 읽기', summary: '', default: 'always', floor: 'always' },
      { name: 'mcp__browser__browser_click', label: '브라우저 누르기', summary: '', default: 'review', floor: 'review' },
    ],
  };
  const l = levelsOf(bot().tools, withBrowser);
  assert.equal(l.mcp__browser__browser_read, 'always');
  assert.equal(l.mcp__browser__browser_click, 'review');
  const off = levelsOf([{ name: 'mcp__browser__browser_click', level: 'block' }], withBrowser);
  assert.equal(off.mcp__browser__browser_click, 'block');
});

test('방식 추정: 바꾸는 도구가 모두 기본 단계로 켜져 있으면 기본, 모두 꺼져 있으면 읽기만, 아니면 도구마다', () => {
  // 웹만 쓰고 예약은 서버 기본으로 열려 있으며 파일 쓰기는 꺼져 있다.
  assert.equal(toolMode(levels(bot()), options), 'custom');
  assert.equal(toolMode({ ...levels(bot()), Write: 'ask' }, options), 'default');
  const allRoutinesOff = Object.fromEntries(Object.values(ROUTINE_TOOL).map((name) => [name, 'block' as const]));
  assert.equal(toolMode({ ...levels(bot()), ...allRoutinesOff }, options), 'readonly');
  assert.equal(toolMode({ ...levels(bot()), Write: 'review' }, options), 'custom');
  assert.equal(toolMode({ ...levels(bot()), Write: 'ask', WebSearch: 'ask' }, options), 'custom');
});

test('방식 적용: 꺼 둔 읽기 도구는 새로 켜지 않고, 기본은 바꾸는 도구를 확인 단계로 켜고, 읽기만은 끄며 둘 다 floor를 지킨다', () => {
  const custom = { ...levels(bot()), WebSearch: 'ask' as const, Write: 'review' as const };
  const def = applyMode(custom, options, 'default');
  assert.deepEqual([def.WebSearch, def.Write, def[ROUTINE_TOOL.create], def.Read, def.Grep], ['always', 'ask', 'ask', 'block', 'block']);
  const off = applyMode({ ...custom, WebFetch: 'block' }, options, 'default');
  assert.equal(off.WebFetch, 'block');
  const ro = applyMode(custom, options, 'readonly');
  assert.deepEqual([ro.WebSearch, ro.WebFetch, ro.Write, ro[ROUTINE_TOOL.list], ro[ROUTINE_TOOL.create]], ['always', 'always', 'block', 'block', 'block']);
  // 읽기만은 어떤 도구도 새로 켜지 않는다(파일 읽기는 꺼진 채).
  assert.deepEqual([ro.Read, ro.Grep], ['block', 'block']);
  // 읽기만으로 저장한 봇에서 기본을 고르면 바꾸는 도구가 다시 켜진다(바뀐 항목이 생긴다).
  const back = applyMode(ro, options, 'default');
  assert.deepEqual([back.Write, back[ROUTINE_TOOL.create]], ['ask', 'ask']);
  assert.equal(toolMode(back, options), 'default');
  for (const l of [def, off, ro]) assert.equal(toolsError(l, options), null);
  assert.deepEqual(applyMode(custom, options, 'custom'), custom);
  assert.equal(toolMode(def, options), 'default');
  assert.equal(toolMode(ro, options), 'readonly');
  assert.deepEqual(usedTools(ro, options), ['웹 검색 바로', '웹 페이지 읽기 바로']);
});

test('도구 단계가 floor보다 느슨하면 막는다', () => {
  assert.equal(toolsError({ ...levels(bot()), [ROUTINE_TOOL.create]: 'review' }, options), "'예약 만들기' 도구는 '내 승인'보다 느슨하게 둘 수 없어요.");
  assert.equal(toolsError({ ...levels(bot()), Write: 'review', [ROUTINE_TOOL.create]: 'block' }, options), null);
});

test('글 칸은 공백만으로 둘 수 없고 길이 상한이 있다', () => {
  assert.equal(checkText('   ', '이름', 20), '이름을 적어 주세요.');
  assert.equal(checkText('가'.repeat(21), '역할', 20), '역할은 20자까지예요.');
  assert.equal(checkText(` ${'가'.repeat(20)} `, '역할', 20), null);
});

test('고칠 때는 준 항목 가운데 바뀐 것만 보낸다', () => {
  const b = bot();
  assert.deepEqual(changedFields(b, { name: b.name, tools: grantsOf(levels(b), options) }, options), {});
  const patch = changedFields(b, { name: '조사봇', title: b.title, tools: grantsOf({ ...levels(b), Write: 'ask' }, options) }, options);
  assert.deepEqual(Object.keys(patch).sort(), ['name', 'tools']);
  assert.equal(patch.tools?.find((g) => g.name === 'Write')?.level, 'ask');
  assert.deepEqual(changedFields(b, { systemPrompt: '새 지침', model: 'sonnet' }, options), { systemPrompt: '새 지침' });
});

test('허브의 예약 요약은 켜진 개수를 말한다', () => {
  assert.equal(routineSummary([]), '없음');
  assert.equal(routineSummary([{ enabled: true }, { enabled: false }]), '1개 켜짐');
  assert.equal(routineSummary([{ enabled: false }, { enabled: false }]), '2개 꺼짐');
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

test('봇 브라우저 도구도 서버가 모든 봇에 기본 단계로 열어 두므로, 적지 않았으면 기본 단계로 보이고 끔으로 적으면 꺼진다', () => {
  const withBrowser: BotOptions = {
    ...options,
    tools: [
      ...options.tools,
      { name: 'mcp__browser__browser_read', label: '브라우저 읽기', summary: '', default: 'always', floor: 'always' },
      { name: 'mcp__browser__browser_click', label: '브라우저 누르기', summary: '', default: 'review', floor: 'review' },
    ],
  };
  const l = levelsOf(bot().tools, withBrowser);
  assert.equal(l.mcp__browser__browser_read, 'always');
  assert.equal(l.mcp__browser__browser_click, 'review');
  const off = levelsOf([{ name: 'mcp__browser__browser_click', level: 'block' }], withBrowser);
  assert.equal(off.mcp__browser__browser_click, 'block');
});


test('묻기는 모든 봇, 개발 작업은 개발자만 기본으로 열며 다른 설정을 저장해도 이 기본값을 덮지 않는다', () => {
  const ask = 'mcp__asks__ask_user';
  const start = 'mcp__jobs__job_start';
  const list = 'mcp__jobs__job_list';
  const status = 'mcp__jobs__job_status';
  const tools: BotOptions['tools'] = [ask, start, list, status].map((name) => ({
    name, label: name, summary: '', default: name === start ? 'ask' : 'always', floor: name === start ? 'ask' : 'always',
  }));
  const opts = { ...options, tools: [...options.tools, ...tools] };
  const dev = bot({ id: 'developer', tools: [...bot().tools, { name: 'mcp__c1__read', level: 'review' }] });
  const current = levelsOf(dev.tools, opts, dev.id);
  assert.deepEqual(tools.map((o) => current[o.name]), ['always', 'ask', 'always', 'always']);
  const copy = levelsOf(dev.tools, opts, 'developer-copy');
  assert.deepEqual(tools.map((o) => copy[o.name]), ['always', 'block', 'block', 'block']);
  const save = (next: typeof current) => changedFields(dev, { tools: grantsOf(next, opts, dev.tools) }, opts);
  assert.deepEqual(save(current), {});
  assert.deepEqual(save({ ...current, WebFetch: 'ask' }).tools, [
    dev.tools[0], { name: 'WebFetch', level: 'ask' }, dev.tools[2],
  ]);
  const blocked = save({ ...current, [ask]: 'block', [start]: 'block' }).tools!;
  const reopened = levelsOf(blocked, opts, dev.id);
  assert.equal(reopened[ask], 'block');
  assert.equal(reopened[start], 'block');
});
