import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkLayers, readTree } from '../scripts/check-layers.ts';

const imp = (to: string) => `import { x } from '${to}';\n`;

test('지금 서버 코드는 계층 규칙을 지킨다', () => {
  assert.deepEqual(checkLayers(readTree(fileURLToPath(new URL('../src', import.meta.url)))), []);
});

test('규칙을 지킨 구조는 통과한다', () => {
  assert.deepEqual(
    checkLayers({
      'main.ts': imp('./compose.ts'),
      'compose.ts': imp('./modules/chat/routes.ts') + imp('./infra/db.ts'),
      'core/errors.ts': '',
      'core/time.ts': `${imp('./errors.ts')}import { x } from 'node:crypto';\n`,
      'infra/db.ts': imp('../core/errors.ts'),
      'adapters/claude/runner.ts': imp('../../core/tools.ts') + imp('../../infra/db.ts'),
      'modules/chat/routes.ts': imp('../../infra/http/router.ts') + imp('../accounts/service.ts'),
      'modules/chat/service.ts': imp('../../adapters/claude/runner.ts') + imp('../runs/store.ts'),
      'modules/runs/store.ts': imp('../../infra/db.ts'),
    }),
    [],
  );
});

test('계층마다 가져오면 안 되는 곳을 가져오면 줄 번호와 고치는 방법을 알린다', () => {
  const cases: Array<[string, string, RegExp]> = [
    ['core/events.ts', '../modules/chat/service.ts', /core는 아무것도 가져오지 않는다.*core로 옮기거나/],
    ['infra/db.ts', '../modules/runs/store.ts', /infra는 core만 가져온다.*compose\.ts에서 연결/],
    ['adapters/claude/runner.ts', '../../modules/bots/permissions.ts', /adapters는 기능 모듈을 모른다/],
    [
      'modules/chat/service.ts',
      '../../infra/http/router.ts',
      /HTTP는 routes\.ts만 안다.*modules\/chat\/routes\.ts/,
    ],
    ['modules/chat/service.ts', '../runs/routes.ts', /routes\.ts는 가져오지 않는다/],
    ['modules/chat/service.ts', './routes.ts', /routes\.ts는 가져오지 않는다\(같은 모듈 안에서도\)/],
    ['modules/chat/service.ts', '../../compose.ts', /조립 파일이라 가져올 수 없다/],
    ['modules/chat/service.ts', '../../../test/x.ts', /src 밖은 가져오지 않는다/],
  ];
  for (const [from, to, why] of cases) {
    const out = checkLayers({ [from]: `// 첫 줄\n${imp(to)}` });
    assert.equal(out.length, 1, `${from} → ${to}: ${out.join(' / ')}`);
    assert.match(out[0], new RegExp(`^${from}:2 → `));
    assert.match(out[0], why);
  }
});

test('type import, export from, 동적 import도 검사한다', () => {
  const src = [
    "import type { A } from '../modules/a/x.ts';",
    "export { B } from '../modules/b/x.ts';",
    "const c = await import('../modules/c/x.ts');",
    "  import '../modules/d/x.ts';",
  ].join('\n');
  assert.equal(checkLayers({ 'core/x.ts': src }).length, 4);
});

test('src 바로 아래에는 main.ts·compose.ts만 둔다', () => {
  assert.match(checkLayers({ 'helpers.ts': '' })[0], /src 바로 아래에는 main\.ts·compose\.ts만/);
});

test('모듈 고리는 한 번만 알리고, routes.ts에서 가져온 것은 고리로 세지 않는다', () => {
  const out = checkLayers({
    'modules/a/service.ts': imp('../b/store.ts'),
    'modules/b/store.ts': imp('../c/store.ts'),
    'modules/c/store.ts': imp('../a/service.ts'),
    'modules/d/routes.ts': imp('../a/service.ts'),
    'modules/a/routes.ts': imp('../d/service.ts'),
  });
  assert.equal(out.length, 1, out.join('\n'));
  assert.match(out[0], /^모듈 고리: a → b → c → a\..*인터페이스로 받게/);
});
