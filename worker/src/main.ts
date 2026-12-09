/**
 * 작업자 프로그램 진입점. 설정을 읽고 두뇌 서버에 연결해 살아 있음을 알리고, 맡은 개발 작업을 실행한다.
 * 종료 코드: 0 정상 종료(SIGINT·SIGTERM), 1 설정 오류, 2 토큰이 틀림(앱에서 다시 받아야 한다).
 */
import { runClaude } from './agent.ts';
import { WorkerClient } from './client.ts';
import { ConfigError, type JobSettings, loadConfig, loadJobSettings } from './config.ts';
import { machineInfo, VERSION } from './info.ts';
import { JobRunner } from './jobs.ts';
import { Workspace } from './workspace.ts';

const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);
/** 끌 때 하던 작업의 마지막 변경을 올리기를 기다리는 최대 시간 */
const SHUTDOWN_MS = 120_000;

async function main(): Promise<number> {
  let loaded: ReturnType<typeof loadConfig>;
  let settings: JobSettings;
  try {
    loaded = loadConfig({ env: process.env });
    settings = loadJobSettings(process.env);
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    log(`설정 오류: ${e.message}`);
    return 1;
  }
  for (const w of loaded.warnings) log(`경고: ${w}`);
  log(
    `my-agent 작업자 ${VERSION} 시작: ${loaded.config.url} (작업 폴더 ${settings.workDir}, 모델 ${settings.model})`,
  );
  const timers = {
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout> | undefined),
  };
  const jobs = new JobRunner({
    ...loaded.config,
    ...timers,
    fetch: globalThis.fetch,
    log,
    workspace: new Workspace(settings.workDir),
    agent: (run) => runClaude(run),
    model: settings.model,
    pushMs: settings.pushSec * 1000,
    resync: () => client.reconnect(),
  });
  const client = new WorkerClient({
    ...loaded.config,
    ...timers,
    fetch: globalThis.fetch,
    log,
    info: machineInfo,
    onEvent: (name, data) => jobs.onEvent(name, data),
  });
  let stopping = false;
  const stop = async () => {
    // 두 번째 신호면 기다리지 않고 끈다.
    if (stopping) process.exit(130);
    stopping = true;
    if (jobs.busy !== undefined) log(`작업 #${jobs.busy}의 변경을 올리고 끝내요.`);
    const limit = Promise.withResolvers<void>();
    setTimeout(limit.resolve, SHUTDOWN_MS).unref();
    await Promise.race([jobs.shutdown(), limit.promise]);
    client.stop();
  };
  process.on('SIGINT', () => void stop());
  process.on('SIGTERM', () => void stop());
  const code = await client.run();
  // 토큰이 틀려 끝날 때도 하던 작업을 정리한다.
  if (!stopping)
    await Promise.race([jobs.shutdown(), new Promise((r) => setTimeout(r, SHUTDOWN_MS).unref())]);
  return code;
}

const code = await main();
process.exitCode = code;
// 정리가 끝나면 저절로 끝나야 하지만, 남은 소켓이 있어도 늦게까지 붙잡히지 않게 한다.
setTimeout(() => process.exit(code), 3000).unref();
