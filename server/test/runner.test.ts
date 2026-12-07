import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decideTool } from '../src/agent/runner.ts';

const allowed = new Set(['Read', 'Write', 'WebSearch']);

test('허용 목록에 없는 도구는 거절한다', () => {
  assert.equal(decideTool('Bash', { command: 'ls' }, allowed, '/srv/ws').behavior, 'deny');
  assert.equal(decideTool('WebSearch', { query: 'x' }, allowed, '/srv/ws').behavior, 'allow');
});

test('파일 도구는 작업 폴더 안 경로만 허용한다', () => {
  assert.equal(decideTool('Write', { file_path: '/srv/ws/a.txt' }, allowed, '/srv/ws').behavior, 'allow');
  assert.equal(decideTool('Write', { file_path: 'sub/b.txt' }, allowed, '/srv/ws').behavior, 'allow');
  assert.equal(decideTool('Write', { file_path: '/etc/passwd' }, allowed, '/srv/ws').behavior, 'deny');
  assert.equal(decideTool('Read', { file_path: '../secret' }, allowed, '/srv/ws').behavior, 'deny');
  assert.equal(decideTool('Read', { file_path: '/srv/ws-other/x' }, allowed, '/srv/ws').behavior, 'deny');
});
