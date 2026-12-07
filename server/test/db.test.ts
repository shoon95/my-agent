import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { MIGRATIONS, openDb, schemaVersion } from '../src/db.ts';

test('스키마 변경을 순서대로 한 번씩만 적용한다', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-db-'));
  const first = openDb(dir, ['CREATE TABLE a (x)']);
  assert.equal(schemaVersion(first), 1);
  first.close();
  // 다시 열면서 새 항목을 더하면 새 항목만 적용된다(첫 항목을 다시 돌리면 "이미 있음" 오류가 난다).
  const second = openDb(dir, ['CREATE TABLE a (x)', 'CREATE TABLE b (y)']);
  assert.equal(schemaVersion(second), 2);
  second.close();
});

test('서버보다 새로운 DB면 열지 않는다', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-db-'));
  openDb(dir, ['CREATE TABLE a (x)', 'CREATE TABLE b (y)']).close();
  assert.throws(() => openDb(dir, ['CREATE TABLE a (x)']), /새로워요/);
});

test('실패한 스키마 변경은 되돌린다', () => {
  const db = openDb(':memory:', []);
  assert.throws(() => openDb(':memory:', ['CREATE TABLE ok (x)', 'NOT SQL']));
  assert.equal(schemaVersion(db), 0);
});

test('기본 스키마로 메모리 DB를 연다', () => {
  const db = openDb(':memory:');
  assert.equal(schemaVersion(db), MIGRATIONS.length);
});
