// 본체 API 이미지 안에서 실행한다. 이 사용자가 혼자 쓰는 공간에 연결한 구글 캘린더에서 from부터 to 전까지의 일정을 읽는다.
// 연결과 로그인은 본체 함수가 맡는다. 일정은 읽기만 하고, 오류 내용은 출력하지 않는다.
// 인자: 사용자 id, from, to(1970년부터 센 ms). src/google-calendar.ts의 readGoogle이 부른다.
import { registerHooks } from "node:module";

// 부른 쪽이 기다리다 끊어도 컨테이너 안의 이 프로세스는 남으므로 스스로 끝낸다.
setTimeout(() => process.exit(1), 40000).unref();
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (!specifier.endsWith(".js")) throw error;
      return next(specifier.replace(/\.js$/, ".ts"), context);
    }
  },
});
const [, userId, ...range] = process.argv;
const [from, to] = range.map((ms) => new Date(Number(ms)));

async function read() {
  if (
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(userId) ||
    !(from < to && to - from <= 48 * 3600000)
  )
    throw new Error("arguments");
  const { readGoogleCalendars } = await import("@rakazo/adapters");
  const { createDb } = await import("@rakazo/db");
  const { prisma } = createDb(process.env.DATABASE_URL);
  // 구글이 늦으면 그 계정만 빼고 답한다.
  const signal = AbortSignal.timeout(15000);
  return readGoogleCalendars(prisma, userId, { from, to }, signal);
}
// 본체의 로그가 결과에 섞이지 않게 한다.
const write = process.stdout.write.bind(process.stdout);
process.stdout.write = () => true;
try {
  write(JSON.stringify(await read()), () => process.exit());
} catch {
  process.exit(1);
}
