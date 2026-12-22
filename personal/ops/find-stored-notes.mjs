// 옛 이미지가 답장 기록에 남긴 개인 비서 자료를 센다. 읽기만 하고 내용은 출력하지 않는다.
// 기록은 암호화되어 있어 SQL로는 볼 수 없다. 본체 설치 폴더에서 API 컨테이너의 코드로 읽는다.
// 사용: docker compose exec -T api node --no-warnings --experimental-transform-types --input-type=module - < find-stored-notes.mjs
import { registerHooks } from "node:module";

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
const { createDb, runAsSystem } = await import("@rakazo/db");
const { contentKeyProviderFromEnv } = await import("@rakazo/adapters");
const url = new URL(process.env.DATABASE_URL);
url.searchParams.set("options", "-c default_transaction_read_only=on");
const { prisma, pool } = createDb(url.href, {
  keyProvider: contentKeyProviderFromEnv(),
});
let read = 0;
const found = [];
await runAsSystem("count stored assistant notes", async () => {
  for (let cursor; ; ) {
    const page = await prisma.message.findMany({
      where: { toolHistory: { not: null }, thread: { bot: { name: "Chief" } } },
      select: { id: true, createdAt: true, toolHistory: true },
      orderBy: { id: "asc" },
      take: 200,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
    });
    if (!page.length) break;
    read += page.length;
    cursor = page.at(-1).id;
    // 개인 비서가 주는 자료에 늘 함께 있는 두 항목이다.
    for (const { toolHistory, createdAt } of page)
      if (toolHistory.includes("botMemory") && toolHistory.includes("conversations"))
        found.push(createdAt.toISOString().slice(0, 10));
  }
});
console.log(`Chief 답장 기록 ${read}개 중 개인 비서 자료가 남은 것: ${found.length}개`);
if (found.length) console.log(`날짜: ${[...new Set(found)].sort().join(", ")}`);
await prisma.$disconnect();
await pool.end();
process.exit();
