import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import {
  type ConvertState,
  checkPaths,
  convertMessage,
  delegateResultText,
  MAX_DELEGATIONS,
  ToolPolicy,
} from '../src/agent/runner.ts';

const ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-ws-')));
const agents = {
  researcher: { description: '조사', prompt: 'p', tools: ['WebSearch', 'WebFetch'], model: 'sonnet' },
  developer: { description: '개발', prompt: 'p', tools: ['Read', 'Write', 'Edit', 'Glob'], model: 'opus' },
};

function policy() {
  return new ToolPolicy({ allowedTools: ['WebSearch', 'WebFetch'], agents, cwd: ws });
}

test('비서 본인은 자기 도구와 위임만 쓰고, 맡은 봇의 파일 도구는 직접 못 쓴다', () => {
  const p = policy();
  assert.equal(p.decide('WebSearch', {}).behavior, 'allow');
  assert.equal(p.decide('Write', { file_path: 'a.txt' }).behavior, 'deny');
  assert.equal(p.decide('Bash', { command: 'ls' }).behavior, 'deny');
  // 맡은 봇(agentID 있음)은 맡은 봇들의 도구를 쓸 수 있다
  assert.equal(p.decide('Write', { file_path: 'a.txt' }, 'agent-1').behavior, 'allow');
  assert.equal(p.decide('Bash', { command: 'ls' }, 'agent-1').behavior, 'deny');
});

test('등록된 봇에게만, 한 요청에 정해진 횟수까지만 맡기고, 맡은 봇은 다시 맡기지 못한다', () => {
  const p = policy();
  assert.equal(p.decide('Agent', { subagent_type: 'general-purpose' }).behavior, 'deny');
  assert.equal(p.decide('Task', { subagent_type: 'developer' }, 'agent-1').behavior, 'deny');
  for (let i = 0; i < MAX_DELEGATIONS; i++) {
    assert.equal(p.decide('Agent', { subagent_type: 'researcher' }).behavior, 'allow');
  }
  assert.equal(p.decide('Agent', { subagent_type: 'researcher' }).behavior, 'deny');
});

test('보여 주는 도구 목록은 비서 도구 + 위임 + 맡은 봇 도구이고, 위임할 봇이 없으면 자기 도구만', () => {
  assert.deepEqual(policy().visibleTools().sort(), [
    'Agent',
    'Edit',
    'Glob',
    'Read',
    'Task',
    'WebFetch',
    'WebSearch',
    'Write',
  ]);
  const alone = new ToolPolicy({ allowedTools: ['WebSearch'], cwd: ws });
  assert.deepEqual(alone.visibleTools(), ['WebSearch']);
});

test('파일 도구는 작업 폴더 안만: 상위 경로, 절대 경로, 밖을 가리키는 패턴을 거절한다', () => {
  assert.equal(checkPaths('Write', { file_path: path.join(ws, 'a.txt') }, ws).behavior, 'allow');
  assert.equal(checkPaths('Write', { file_path: 'sub/new/b.txt' }, ws).behavior, 'allow');
  assert.equal(checkPaths('Write', { file_path: '/etc/passwd' }, ws).behavior, 'deny');
  assert.equal(checkPaths('Read', { file_path: '../secret' }, ws).behavior, 'deny');
  assert.equal(checkPaths('Glob', { pattern: '**/*.ts' }, ws).behavior, 'allow');
  assert.equal(checkPaths('Glob', { pattern: '../*' }, ws).behavior, 'deny');
  assert.equal(checkPaths('Glob', { pattern: '/etc/*' }, ws).behavior, 'deny');
  assert.equal(checkPaths('Grep', { glob: '../**/*.db' }, ws).behavior, 'deny');
});

test('작업 폴더 안의 심볼릭 링크로 밖에 나가는 경로를 거절한다', () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-out-'));
  fs.writeFileSync(path.join(outside, 'x.txt'), 'secret');
  fs.symlinkSync(outside, path.join(ws, 'link'));
  assert.equal(checkPaths('Read', { file_path: 'link/x.txt' }, ws).behavior, 'deny');
  assert.equal(checkPaths('Write', { file_path: 'link/new.txt' }, ws).behavior, 'deny');
});

test('대상이 없는 심볼릭 링크로 작업 폴더 밖에 새 파일을 만들지 못한다', () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-out-'));
  fs.symlinkSync(path.join(outside, 'new.txt'), path.join(ws, 'dangling'));
  fs.symlinkSync(path.join(outside, 'nodir', 'deep'), path.join(ws, 'dangling-dir'));
  assert.equal(checkPaths('Write', { file_path: 'dangling' }, ws).behavior, 'deny');
  assert.equal(checkPaths('Write', { file_path: 'dangling-dir/x.txt' }, ws).behavior, 'deny');
  // 작업 폴더 안을 가리키는 끊긴 링크는 허용한다
  fs.symlinkSync(path.join(ws, 'later.txt'), path.join(ws, 'inside-link'));
  assert.equal(checkPaths('Write', { file_path: 'inside-link' }, ws).behavior, 'allow');
  // 서로를 가리키는 링크는 거절한다
  fs.symlinkSync(path.join(ws, 'loop-b'), path.join(ws, 'loop-a'));
  fs.symlinkSync(path.join(ws, 'loop-a'), path.join(ws, 'loop-b'));
  assert.equal(checkPaths('Write', { file_path: 'loop-a' }, ws).behavior, 'deny');
});

test('폴더 링크를 거친 상대 경로 끊긴 링크도 실제 위치 기준으로 검사한다', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rel-')));
  const w = path.join(root, 'ws');
  fs.mkdirSync(path.join(w, 'a', 'b', 'c'), { recursive: true });
  // a/b/c/s는 작업 폴더 자신, d는 작업 폴더 상위의 없는 파일을 가리킨다
  fs.symlinkSync(w, path.join(w, 'a', 'b', 'c', 's'));
  fs.symlinkSync('../outside/z', path.join(w, 'd'));
  assert.equal(checkPaths('Write', { file_path: 'a/b/c/s/d' }, w).behavior, 'deny');
  // sub/up -> .. 와 escape -> ../outside.txt
  fs.mkdirSync(path.join(w, 'sub'));
  fs.symlinkSync('..', path.join(w, 'sub', 'up'));
  fs.symlinkSync('../outside.txt', path.join(w, 'escape'));
  assert.equal(checkPaths('Write', { file_path: 'sub/up/escape' }, w).behavior, 'deny');
});

test('같은 도구 호출은 한 번만 판단해서 위임 횟수가 두 번 세어지지 않는다', () => {
  const p = policy();
  for (let i = 0; i < MAX_DELEGATIONS; i++) {
    const input = { subagent_type: 'researcher' };
    assert.equal(p.decideOnce(`t${i}`, 'Agent', input).behavior, 'allow');
    // 훅과 canUseTool이 같은 호출로 두 번 불러도 같은 답
    assert.equal(p.decideOnce(`t${i}`, 'Agent', input).behavior, 'allow');
  }
  assert.equal(p.decideOnce('t-over', 'Agent', { subagent_type: 'researcher' }).behavior, 'deny');
  // 비서 본인이 맡은 봇의 읽기 도구를 직접 쓰면 거절
  assert.equal(p.decideOnce('r1', 'Read', { file_path: 'a.txt' }).behavior, 'deny');
});

test('SDK 메시지를 위임 시작·끝 이벤트로 바꾼다', () => {
  const st: ConvertState = { delegated: new Set(), streamedText: '', model: 'm' };
  const assistant = {
    type: 'assistant',
    parent_tool_use_id: null,
    message: {
      content: [
        {
          type: 'tool_use',
          id: 't1',
          name: 'Agent',
          input: { subagent_type: 'researcher', description: '조사', prompt: 'p' },
        },
        { type: 'tool_use', id: 't2', name: 'WebSearch', input: {} },
      ],
    },
  } as unknown as SDKMessage;
  assert.deepEqual(convertMessage(assistant, st), [
    { type: 'delegate', toolUseId: 't1', bot: 'researcher', title: '조사', prompt: 'p' },
    { type: 'tool', name: 'WebSearch' },
  ]);
  const ok = {
    type: 'user',
    parent_tool_use_id: null,
    message: {
      content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: '결과' }] }],
    },
  } as unknown as SDKMessage;
  assert.deepEqual(convertMessage(ok, st), [
    { type: 'delegate_done', toolUseId: 't1', ok: true, result: '결과' },
  ]);
  // 같은 id는 한 번만 끝난다. 실패(is_error)도 그대로 전한다.
  assert.deepEqual(convertMessage(ok, st), []);
  st.delegated.add('t3');
  const fail = {
    type: 'user',
    parent_tool_use_id: null,
    message: { content: [{ type: 'tool_result', tool_use_id: 't3', is_error: true, content: '실패' }] },
  } as unknown as SDKMessage;
  assert.deepEqual(convertMessage(fail, st), [
    { type: 'delegate_done', toolUseId: 't3', ok: false, result: '실패' },
  ]);
});

test('결과 글은 구조화된 결과를 먼저 쓰고, 없으면 SDK 머리말을 뗀다', () => {
  assert.equal(delegateResultText({ content: [{ type: 'text', text: '보고서' }] }, '무시'), '보고서');
  const wrapped =
    '<tools-used-before-summary>WebFetch</tools-used-before-summary>\n\n[Subagent hand-back] The text below is the final report.\nsome note\nThe report follows:\n  서울 맑음';
  assert.equal(delegateResultText(undefined, wrapped), '서울 맑음');
});
