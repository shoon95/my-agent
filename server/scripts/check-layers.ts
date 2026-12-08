/**
 * 서버 계층 규칙 검사. `pnpm lint`가 부른다. 규칙과 이유는 docs/architecture.md에 있다.
 * 1. core는 아무것도 가져오지 않는다.
 * 2. infra는 core만 가져온다.
 * 3. adapters는 core·infra만 가져온다(모듈을 모른다).
 * 4. 모듈에서는 routes.ts만 infra/http를 가져온다.
 * 5. routes.ts는 아무도(같은 모듈도) 가져오지 않고, 모듈끼리 고리를 만들지 않는다.
 * 6. compose.ts·main.ts만 모든 것을 가져오고, 아무도 이 둘을 가져오지 않는다.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';

/** src 기준 경로(posix) → 소스 */
export type Files = Record<string, string>;

const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)['"]([^'"]+)['"]/gm;
const ENTRY = new Set(['main.ts', 'compose.ts']);

type Where = { layer: 'entry' | 'core' | 'infra' | 'adapters' | 'modules' | 'other'; module?: string };

function where(path: string): Where {
  if (ENTRY.has(path)) return { layer: 'entry' };
  const [top, mod] = path.split('/');
  if (top === 'core' || top === 'infra' || top === 'adapters') return { layer: top };
  if (top === 'modules' && mod && path.split('/').length > 2) return { layer: 'modules', module: mod };
  return { layer: 'other' };
}

/** 규칙을 어긴 곳마다 "파일:줄 → 대상: 이유와 고치는 방법" 한 줄을 돌려준다. */
export function checkLayers(files: Files): string[] {
  const out: string[] = [];
  const edges = new Map<string, Set<string>>();
  for (const [from, src] of Object.entries(files)) {
    const a = where(from);
    if (a.layer === 'other') {
      out.push(
        `${from}: src 바로 아래에는 main.ts·compose.ts만 둔다. core·infra·adapters·modules/<기능> 중 맞는 곳으로 옮기세요.`,
      );
      continue;
    }
    for (const m of src.matchAll(IMPORT)) {
      const spec = m[1];
      if (!spec.startsWith('.')) continue;
      const to = posix.normalize(posix.join(posix.dirname(from), spec));
      const b = where(to);
      const line = src.slice(0, m.index).split('\n').length;
      const bad = (why: string) => out.push(`${from}:${line} → ${to}: ${why}`);
      if (to.startsWith('../')) bad('src 밖은 가져오지 않는다.');
      else if (b.layer === 'entry') {
        if (a.layer !== 'entry')
          bad('compose.ts·main.ts는 조립 파일이라 가져올 수 없다. 필요한 것을 맞는 계층 파일로 옮기세요.');
      } else if (a.layer === 'core' && b.layer !== 'core')
        bad(
          'core는 아무것도 가져오지 않는다. 필요한 타입을 core로 옮기거나, 이 코드를 그 타입이 있는 계층으로 옮기세요.',
        );
      else if (a.layer === 'infra' && b.layer !== 'core' && b.layer !== 'infra')
        bad(
          'infra는 core만 가져온다. 기능 코드가 필요하면 함수·인터페이스로 받고 compose.ts에서 연결하세요.',
        );
      else if (a.layer === 'adapters' && b.layer === 'modules')
        bad(
          'adapters는 기능 모듈을 모른다. 필요한 타입은 core로 옮기고, 기능 동작은 compose.ts에서 주입하세요.',
        );
      else if (a.layer === 'modules' && a.module) {
        const file = posix.basename(from);
        if (to.startsWith('infra/http/') && file !== 'routes.ts')
          bad(
            `HTTP는 routes.ts만 안다. 요청·응답 처리는 modules/${a.module}/routes.ts로 옮기고, 규칙 코드는 AppError를 던지세요.`,
          );
        if (b.layer === 'modules' && posix.basename(to) === 'routes.ts')
          bad(
            'routes.ts는 가져오지 않는다(같은 모듈 안에서도). 그 모듈의 공개 파일(service·store 등)을 쓰세요.',
          );
        if (b.layer === 'modules' && b.module && b.module !== a.module) {
          // routes.ts는 아무도 가져오지 않으니 고리에 들 수 없다. 고리는 규칙 코드끼리만 센다.
          if (file !== 'routes.ts') {
            const set = edges.get(a.module) ?? new Set<string>();
            set.add(b.module);
            edges.set(a.module, set);
          }
        }
      }
    }
  }
  for (const cycle of cycles(edges))
    out.push(
      `모듈 고리: ${cycle.join(' → ')}. 한쪽이 필요한 것을 인터페이스로 받게 하세요(받는 모듈에 인터페이스를 두고 compose.ts에서 연결).`,
    );
  return out;
}

/** 모듈 그래프의 고리를 하나씩(같은 고리는 한 번만) 찾는다. */
function cycles(edges: Map<string, Set<string>>): string[][] {
  const found: string[][] = [];
  const seen = new Set<string>();
  const done = new Set<string>();
  const visit = (node: string, path: string[]) => {
    const at = path.indexOf(node);
    if (at >= 0) {
      const cycle = path.slice(at);
      const key = [...cycle].sort().join(',');
      if (!seen.has(key)) {
        seen.add(key);
        found.push([...cycle, node]);
      }
      return;
    }
    if (done.has(node)) return;
    for (const next of edges.get(node) ?? []) visit(next, [...path, node]);
    done.add(node);
  };
  for (const node of [...edges.keys()].sort()) visit(node, []);
  return found;
}

/** dir 아래 .ts 파일을 dir 기준 경로로 읽는다. */
export function readTree(dir: string): Files {
  const files: Files = {};
  for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!e.isFile() || !e.name.endsWith('.ts')) continue;
    const full = posix.join(e.parentPath.split('\\').join('/'), e.name);
    files[posix.relative(dir, full)] = readFileSync(full, 'utf8');
  }
  return files;
}

if (import.meta.main) {
  const problems = checkLayers(readTree(fileURLToPath(new URL('../src', import.meta.url))));
  if (problems.length) {
    console.error(`계층 규칙 위반 ${problems.length}건 (docs/architecture.md):\n${problems.join('\n')}`);
    process.exit(1);
  }
  console.log('계층 규칙 통과');
}
