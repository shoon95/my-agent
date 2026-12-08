import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';

const SCREENS = join(import.meta.dirname, '../src/app');
/** 화면이 서버 호출 모듈을 직접 가져오는 import. '@/...'와 상대 경로를 모두 잡는다. */
const API_IMPORT = /from\s+['"]([^'"]*(?:features\/[^/'"]+\/api|shared\/api\/[^'"]+))['"]/g;

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : [],
  );
}

/** 화면 파일에서 규칙을 어긴 import를 "파일: 경로"로 돌려준다. */
export function screenApiImports(dir: string): string[] {
  return files(dir).flatMap((f) =>
    [...readFileSync(f, 'utf8').matchAll(API_IMPORT)].map((m) => `${relative(dir, f)}: ${m[1]}`),
  );
}

test('화면(src/app)은 서버 호출 모듈(features/*/api, shared/api)을 직접 가져오지 않는다', () => {
  const bad = screenApiImports(SCREENS);
  assert.deepEqual(
    bad,
    [],
    `화면이 서버를 직접 부르고 있어요:\n  ${bad.join('\n  ')}\n` +
      '고치는 방법: 호출과 로딩·오류 상태를 features/<기능>/hooks.ts의 훅(예: useLogin)으로 옮기고, 화면은 그 훅만 쓰세요.',
  );
});
