// 본체 API 이미지 안에서 실행한다. 이 사용자가 혼자 쓰는 공간의 달력에서 from부터 to 전까지의 일정을 읽는다.
// 달력 화면과 같은 본체 함수로 읽고 봇의 예약은 뺀다. 읽기만 하고, 오류 내용은 출력하지 않는다.
// 인자: 사용자 id, from, to(1970년부터 센 ms). src/activity.ts의 readCalendar가 부른다.
import { registerHooks } from "node:module";

// 부른 쪽이 기다리다 끊어도 컨테이너 안의 이 프로세스는 남으므로 스스로 끝낸다.
setTimeout(() => process.exit(1), 25000).unref();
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
  const { createDb, listWorkspaceCalendarRange, runAsSystem, runAsTenant } =
    await import("@rakazo/db");
  const url = new URL(process.env.DATABASE_URL);
  url.searchParams.set("options", "-c default_transaction_read_only=on");
  const { prisma } = createDb(url.href);
  const spaces = await runAsSystem("find the person's own spaces", () =>
    prisma.space.findMany({
      where: {
        createdByUser: { id: userId, deactivatedAt: null },
        deletingAt: null,
        pausedAt: null,
        memberships: { some: { userId }, none: { userId: { not: userId } } },
      },
      select: { id: true },
    }),
  );
  const found = [];
  for (const { id: spaceId } of spaces) {
    const actor = { spaceId, userId };
    const entries = await runAsTenant(actor, () =>
      listWorkspaceCalendarRange(prisma, actor, { from, to }),
    );
    for (const { source, title, startsAt, endsAt, allDay } of entries)
      if (source !== "routine")
        found.push({
          // 본체는 회의 이름을 저장하지 않는다.
          title: source === "collection" ? title.slice(0, 100) : "회의",
          at: Date.parse(startsAt),
          end: endsAt && Date.parse(endsAt),
          allDay,
          ...(source !== "collection" && { unnamed: true }),
        });
  }
  return found.sort((a, b) => a.at - b.at).slice(0, 200);
}
try {
  process.stdout.write(JSON.stringify(await read()), () => process.exit());
} catch {
  process.exit(1);
}
