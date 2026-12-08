import { createApp } from './app.ts';
import { ConfigError, loadConfig } from './config.ts';
import { openDb } from './db.ts';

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
  const { server, routines } = createApp(config, db);
  server.listen(config.port, config.host, () => {
    console.log(`my-agent 서버 시작: http://${config.host}:${config.port}`);
    routines.start();
  });
  const stop = () => {
    routines.stop();
    server.close(() => {
      db.close();
      process.exit(0);
    });
    // 이벤트 채널(/v1/events)은 끝나지 않는 연결이라 닫아 주지 않으면 close가 끝나지 않는다.
    server.closeAllConnections();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main();
