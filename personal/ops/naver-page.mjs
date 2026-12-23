// 본체 API 이미지 안에서 실행한다. 입력은 stdin 한 줄로만 받는다.
// 화면 내용은 결과 JSON으로만 내보내고 오류는 정해진 코드만 쓴다. DB 오류나 토큰을 출력하지 않는다.
import { createRequire } from "node:module";
import { createInterface } from "node:readline";

class Refused extends Error {}
const hosts = ["mail.naver.com", "nid.naver.com"];
// packages/core run-state.ts의 ACTIVE_RUN_STATUSES. 봇이 일하는 동안에는 화면을 만지지 않는다.
const activeRuns = [
  "queued",
  "leased",
  "running",
  "waiting_input",
  "waiting_takeover",
];
const text = (value, max) =>
  typeof value === "string" && value.length > 0 && value.length <= max;

/** 허용한 명령만 supervisor 요청으로 옮긴다. 모르는 명령, 주소, 동작은 거절한다. */
export function pageCommand({ command, url, query, actions }) {
  if (command === "snapshot" && query === undefined) return { command };
  if (command === "snapshot" && text(query, 100)) return { command, query };
  if (command === "navigate" && URL.canParse(url)) {
    const to = new URL(url);
    if (
      to.protocol === "https:" &&
      hosts.includes(to.host) &&
      !to.username &&
      !to.password
    )
      return { command, url: to.href };
  }
  if (command === "act" && Array.isArray(actions) && actions.length === 1) {
    const { kind, ref, text: value } = actions[0] ?? {};
    if (kind === "click" && text(ref, 200))
      return { command, actions: [{ kind, ref }] };
    if (kind === "fill" && text(ref, 200) && text(value, 200))
      return { command, actions: [{ kind, ref, text: value }] };
  }
  throw new Refused("command");
}

/** 이 사용자가 지금 제어권을 쥔 본인 전용 네이버 컴퓨터만 찾는다. 조건이 하나라도 다르면 거절한다. */
export async function ownComputer(db, { account, space, bot, lease }) {
  if (![account, space, bot, lease].every((value) => text(value, 200)))
    throw new Refused("control");
  await db.query("BEGIN READ ONLY");
  try {
    // API의 DB 역할은 행 수준 보안을 받으므로 공간을 먼저 정해야 행이 보인다.
    await db.query("SELECT set_config('app.space_id', $1, true)", [space]);
    const { rows } = await db.query(
      `SELECT c."providerRef" ref, c."homeKey" home
      FROM bots b JOIN computers c ON c.id=b."computerId" AND c."spaceId"=b."spaceId"
      WHERE b.id=$1 AND b."spaceId"=$2 AND b."userId"=$3::text
        AND b."spawnKey"='personal:naver:'||$3::text AND b."archivedAt" IS NULL
        AND c.scope='dedicated' AND c.kind='docker' AND c.state='running'
        AND c."providerRef" IS NOT NULL AND c."maintenanceId" IS NULL
        AND c."controlHolder"='user' AND c."controlBotId"=b.id
        AND c."controlUserId"=$3::text AND c."controlLeaseId"=$4
        AND c."controlLeaseExpiresAt">(now() AT TIME ZONE 'UTC')
        AND NOT EXISTS (SELECT 1 FROM runs r
          WHERE r."spaceId"=$2 AND r."botId"=b.id AND r.status=ANY($5::text[]))`,
      [bot, space, account, lease, activeRuns],
    );
    if (rows.length !== 1) throw new Refused("control");
    return rows[0];
  } finally {
    await db.query("ROLLBACK");
  }
}

async function browse(computer, { space, bot }, body) {
  const response = await fetch(
    process.env.SANDBOX_SUPERVISOR_URL.replace(/\/$/, "") +
      `/computers/${encodeURIComponent(computer.ref)}/browser`,
    {
      method: "POST",
      headers: {
        authorization: "Bearer " + process.env.SANDBOX_SUPERVISOR_TOKEN,
        "content-type": "application/json",
        "x-rakazo-space-id": space,
        "x-rakazo-bot-id": computer.home,
        "x-rakazo-screen-id": bot,
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(28000),
    },
  );
  const page = response.ok ? await response.json() : {};
  if (page.ok !== true) throw new Refused("page");
  return { url: page.url, tree: page.tree, elements: page.elements };
}

async function main() {
  const { Client } = createRequire("/app/packages/db/package.json")("pg");
  const db = new Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 5000,
    statement_timeout: 5000,
  });
  const lines = createInterface({ input: process.stdin, terminal: false });
  let result;
  try {
    const { value } = await lines[Symbol.asyncIterator]().next();
    const input = JSON.parse(value);
    const body = pageCommand(input);
    await db.connect();
    result = await browse(await ownComputer(db, input), input, body);
  } catch (error) {
    result = { error: error instanceof Refused ? error.message : "server" };
    process.exitCode = 1;
  } finally {
    lines.close();
    await db.end().catch(() => {});
  }
  console.log(JSON.stringify(result));
}
if (process.argv[1] === "page") await main();
