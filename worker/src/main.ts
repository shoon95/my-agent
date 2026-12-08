/**
 * 작업자 프로그램 진입점. 설정을 읽고 두뇌 서버에 연결해 살아 있음을 알린다.
 * 종료 코드: 0 정상 종료(SIGINT·SIGTERM), 1 설정 오류, 2 토큰이 틀림(앱에서 다시 받아야 한다).
 */
import { WorkerClient } from './client.ts';
import { ConfigError, loadConfig } from './config.ts';
import { machineInfo, VERSION } from './info.ts';

const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);

async function main(): Promise<number> {
  let loaded: ReturnType<typeof loadConfig>;
  try {
    loaded = loadConfig({ env: process.env });
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    log(`설정 오류: ${e.message}`);
    return 1;
  }
  for (const w of loaded.warnings) log(`경고: ${w}`);
  log(`my-agent 작업자 ${VERSION} 시작: ${loaded.config.url}`);
  const client = new WorkerClient({
    ...loaded.config,
    fetch: globalThis.fetch,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout> | undefined),
    log,
    info: machineInfo,
  });
  process.once('SIGINT', () => client.stop());
  process.once('SIGTERM', () => client.stop());
  return client.run();
}

const code = await main();
process.exitCode = code;
// 정리가 끝나면 저절로 끝나야 하지만, 남은 소켓이 있어도 늦게까지 붙잡히지 않게 한다.
setTimeout(() => process.exit(code), 3000).unref();
