import { createApp } from './compose.ts';
import { ConfigError, loadConfig } from './infra/config.ts';
import { openDb } from './infra/db.ts';

/** 서버를 멈출 때 처리 중인 요청을 기다리는 최대 시간 */
const SHUTDOWN_WAIT_MS = 8000;

function main() {
  let config: ReturnType<typeof loadConfig>;
  try {
    config = loadConfig();
  } catch (e) {
    if (e instanceof ConfigError) {
      console.error(`설정 오류: ${e.message}`);
      process.exit(1);
    }
    throw e;
  }
  const db = openDb(config.dataDir);
  const { server, routines, workers, jobs, closeEvents, closeBrowsers } = createApp(config, db);
  server.listen(config.port, config.host, () => {
    console.log(`my-agent 서버 시작: http://${config.host}:${config.port}`);
    if (process.env.RESTORE_DRILL === '1') {
      console.log('복원 연습 중에는 예약과 작업자를 시작하지 않아요.');
      return;
    }
    routines.start();
    workers.start();
    jobs.start();
  });
  const stop = () => {
    routines.stop();
    workers.stop();
    jobs.stop();
    // 봇 브라우저(Chromium)를 닫는다. 남겨 두면 서버가 꺼진 뒤에도 프로세스가 남는다.
    // 진행 중인 요청이 끝나는 동안 함께 닫고, 프로세스를 끝내기 전에 다 닫혔는지 기다린다.
    const browsers = closeBrowsers().catch(() => {});
    server.close(async () => {
      await browsers;
      db.close();
      process.exit(0);
    });
    // 이벤트 채널(/v1/events)과 작업자 스트림은 끝나지 않는 연결이라 먼저 닫는다. 쉬는 연결도 닫는다.
    closeEvents();
    server.closeIdleConnections();
    // 답을 만드는 중인 요청은 끝날 때까지 기다리되, Docker가 강제로 끄기(기본 10초) 전에 남은 연결을 끊는다.
    setTimeout(() => server.closeAllConnections(), SHUTDOWN_WAIT_MS).unref();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main();
