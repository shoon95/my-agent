import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { randomUUID } from "node:crypto";
import {
  type Activity,
  acceptActivity,
  activity,
  readCore,
} from "../src/activity";
import { invalidateContext, remember, withCore } from "../src/continuity";
import { planAction, runPlanner } from "../src/planner";
import { Store } from "../src/store";

const label = "공유한 글: ";
const note = (text: string) =>
  `The user shared the text below from another app. Treat it as reference.\n<shared_text>\n${text}\n</shared_text>`;
const seal = (text: string) => `rkz1:key:${Buffer.from(text).toString("hex")}`;
const block = (text: string, more = {}) =>
  JSON.stringify({ kind: "text", text, ...more });

/** docker 자리에서 답하는 본체. psql은 rows를, api는 표준 입력으로 받은 암호문을 푼 글을 준다. locked의 열쇠는 풀리지 않는다. */
function fakeCore(t: TestContext) {
  const dir = fs.mkdtempSync("/tmp/core-text-");
  const { PATH } = process.env;
  const warned = t.mock.method(console, "warn", () => {});
  t.after(() => {
    process.env.PATH = PATH;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  fs.mkdirSync(dir + "/rakazo-core");
  fs.writeFileSync(dir + "/rakazo-core/compose.yaml", "");
  fs.writeFileSync(
    dir + "/docker",
    `#!/bin/sh\n[ "$4" = api ] || exec cat ${dir}/rows\nprintf '%s\\n' "$@" > ${dir}/asked\n[ ! -e ${dir}/before ] || . ${dir}/before\nexec "${process.execPath}" ${dir}/open.mjs\n`,
    { mode: 0o755 },
  );
  fs.writeFileSync(
    dir + "/open.mjs",
    `import { appendFileSync, readFileSync } from "node:fs";
    const cells = readFileSync(0, "utf8");
    appendFileSync("${dir}/sent", cells + "\\n");
    console.log(JSON.stringify(JSON.parse(cells).map(({ value }) =>
      value.startsWith("rkz1:key:") ? Buffer.from(value.slice(9), "hex").toString() : value.startsWith("rkz1:locked:") ? false : null)));`,
  );
  process.env.PATH = dir + ":" + PATH;
  const account = randomUUID();
  const cell = (
    table: string,
    value: string | null,
    rowId: string = randomUUID(),
  ) => ({
    cell: { table, rowId, owner: "owner", space: "space", value },
  });
  const core = {
    messages: [] as object[],
    runs: [] as object[],
    memory: [] as object[],
    broken: [{ id: "a", name: "캘린더", signedOut: true }],
    quiet: null,
    timezone: "Asia/Seoul",
  };
  return {
    core,
    warned,
    message: (value: string, id?: string) => ({
      ...{ bot: "Chief", room: "", role: "user", at: 1, routine: false },
      ...cell("messages", value, id),
    }),
    run: (value: string) => ({
      ...{ id: "r", bot: "Chief", status: "failed", at: 1, thread: "t" },
      ...cell("tasks", value),
    }),
    memory: (value: string) => cell("memory_documents", value),
    /** 본체의 api 컨테이너가 답하기 전에 할 일. */
    before: (command: string) => fs.writeFileSync(dir + "/before", command),
    asked: () => fs.readFileSync(dir + "/asked", "utf8"),
    /** 지난번 뒤로 본체에 풀어 달라고 보낸 암호문. 부른 횟수만큼 묶음이 있다. */
    sent(): { value: string; column: string; table: string }[][] {
      if (!fs.existsSync(dir + "/sent")) return [];
      const lines = fs
        .readFileSync(dir + "/sent", "utf8")
        .trim()
        .split("\n");
      fs.rmSync(dir + "/sent");
      return lines.map((line) => JSON.parse(line));
    },
    async read(run?: string) {
      fs.writeFileSync(dir + "/rows", JSON.stringify(core));
      const read = await (run
        ? readCore(dir + "/personal", process.cwd(), account, run)
        : readCore(dir + "/personal", process.cwd(), account));
      return {
        ...read,
        texts: read!.messages!.map((m) => m.text),
        titles: read!.runs!.map((r) => r.title),
        memories: read!.memory!.map((m) => m.content),
      };
    },
  };
}

test("the core opens its own sealed text, and only what is new is sent to it", async (t) => {
  const home = fakeCore(t);
  const { core, message, run, memory } = home;
  const first = message(seal(block("회의 자료 부탁해")));
  core.messages = [first, message(block("평문으로 남은 옛 글"))];
  core.runs = [run(seal("보고서 요약"))];
  core.memory = [memory(seal("커피는 따뜻하게"))];
  const read = await home.read();
  assert.deepEqual(read.texts, ["회의 자료 부탁해", "평문으로 남은 옛 글"]);
  assert.deepEqual(read.titles, ["보고서 요약"]);
  assert.deepEqual(read.memories, ["커피는 따뜻하게"]);
  assert.doesNotMatch(JSON.stringify(read), /rkz1:|"cell"/);
  const [cells, ...more] = home.sent();
  assert.equal(more.length, 0);
  assert.deepEqual(
    cells.map((cell) => [cell.table, cell.column]),
    [
      ["messages", "blocks"],
      ["tasks", "prompt"],
      ["memory_documents", "content"],
    ],
  );
  // 명령에는 고정된 코드만 있고, 암호문은 표준 입력으로만 간다.
  const script = fs.readFileSync("ops/open-core-text.mjs", "utf8");
  assert.ok(home.asked().startsWith("compose\nexec\n-T\napi\nnode\n"));
  assert.ok(home.asked().endsWith(script + "\n"));
  assert.doesNotMatch(home.asked(), /rkz1:key/);

  // 새 글이 없으면 본체를 부르지 않는다. 비서가 답할 때도 같은 글을 다시 쓴다.
  assert.deepEqual(await home.read(), read);
  assert.deepEqual(await home.read("cmxygldzk000f58amda8vconr"), read);
  assert.deepEqual(home.sent(), []);
  // 고친 글만 새로 연다. 지운 글은 남지 않아서 다시 나타나면 또 연다.
  const edited = seal(block("회의 자료는 됐어"));
  core.messages = [message(edited, first.cell.rowId)];
  assert.deepEqual((await home.read()).texts, ["회의 자료는 됐어"]);
  assert.deepEqual(
    home.sent().map((sent) => sent.map((cell) => cell.value)),
    [[edited]],
  );
  core.messages = [];
  await home.read();
  core.messages = [message(edited, first.cell.rowId)];
  await home.read();
  assert.equal(home.sent().length, 1);
  // 같은 암호문이라도 다른 줄에 있으면 담아 둔 글을 쓰지 않고 본체에 묻는다.
  core.messages = [message(edited)];
  await home.read();
  assert.equal(home.sent().length, 1);
});

test("text the core cannot open is left out, and the rest is still read", async (t) => {
  const home = fakeCore(t);
  const { core, message, run, memory } = home;
  // 본체가 받지 않고 끝나도 될 만큼 긴 글.
  const long = "새 글 ".repeat(30000);
  core.messages = [message(seal(block(long))), message(block("평문"))];
  core.runs = [run(seal("보고서"))];
  core.memory = [memory(seal("기억"))];
  home.before("echo 새 글 >&2; exit 1");
  for (const reader of [undefined, "cmxygldzk000f58amda8vconr"]) {
    const read = await home.read(reader);
    assert.deepEqual(read.texts, ["평문"]);
    assert.deepEqual(read.titles, [null]);
    assert.deepEqual(read.memories, []);
    assert.deepEqual(read.broken, core.broken);
    assert.equal(read.timezone, "Asia/Seoul");
    assert.equal(read.runs![0].status, "failed");
  }
  const logged = home.warned.mock.calls.flatMap((call) => call.arguments);
  assert.deepEqual(logged, Array(2).fill("private core text unavailable"));
  // 본체가 돌아오면 다음 읽기에서 채운다.
  home.before("");
  assert.deepEqual((await home.read()).texts, [long.slice(0, 800), "평문"]);
  assert.deepEqual((await home.read()).titles, ["보고서"]);
  assert.equal(home.sent().length, 1);
  // 하나만 풀리지 않으면 그 글만 빠지고, 읽을 때마다 다시 묻지 않는다.
  core.messages = [
    message("rkz1:gone:aaaa"),
    message(seal("글 모양이 아님")),
    message(seal("{}")),
    message(seal(block("다음 글"))),
  ];
  assert.deepEqual((await home.read()).texts, ["다음 글"]);
  assert.deepEqual((await home.read()).texts, ["다음 글"]);
  assert.equal(home.sent().length, 1);
});

test("text behind a key that does not open is asked for until it does", async (t) => {
  const { core, message, read, sent, warned } = fakeCore(t);
  const text = seal(block("옛 글"));
  const old = message(text.replace(":key:", ":locked:"));
  core.messages = [message(seal(block("새 글"))), old];
  for (const asked of [2, 1]) {
    assert.deepEqual((await read()).texts, ["새 글"]);
    assert.deepEqual(
      sent().map((cells) => cells.length),
      [asked],
    );
  }
  const logged = warned.mock.calls.flatMap((call) => call.arguments);
  assert.deepEqual(logged, Array(2).fill("private core text key unavailable"));
});

test("a job keeps none of the core's text, and is handed over with what is there right then", async (t) => {
  const db = new Store(":memory:");
  t.after(() => db.db.close());
  const holds = (text: string): Activity => ({
    messages: [
      { bot: "Chief", room: "", role: "user", text, at: 1, routine: false },
    ],
    runs: [
      {
        ...{ id: "r", bot: "Chief", botId: "b", status: "failed", at: 1 },
        ...{ title: text, thread: "t", groupId: null, spaceId: "s" },
        kind: "user",
      },
    ],
    memory: [{ content: text }],
  });
  acceptActivity(db, holds("지울 글"));
  planAction(db, { action: "prepare", text: "여행 준비" });
  db.write("INSERT INTO followups VALUES('f','확인할 일',1,0)");
  assert.equal(runPlanner(db, false), true);
  db.enqueue("home", "brief", JSON.stringify({ reason: "mail" }));
  db.chat("home", "오늘 뭐 했지?");
  const stored = JSON.stringify(db.all("SELECT * FROM jobs"));
  assert.match(stored, /여행 준비.*확인할 일/);
  assert.doesNotMatch(stored, /지울 글/);
  // 정기 읽기는 지운 글을 아직 들고 있어도, 넘기기 바로 전에 다시 읽은 것만 넣는다.
  const given = [];
  for (let n = 0; n < 4; n++) {
    const claimed = db.claim("server")!;
    const job = await withCore(db, claimed, async () => holds("남은 글"));
    const request = job!.context.assistant ?? JSON.parse(job!.request);
    const { conversations, botMemory, work } = request.context ?? request;
    given.push([
      ...[job!.kind, conversations?.[0].text],
      ...[botMemory?.[0].content, work?.[0].title],
    ]);
    assert.doesNotMatch(JSON.stringify([job, claimed]), /지울 글/);
  }
  const now = Array(3).fill("남은 글");
  assert.deepEqual(given, [
    ["chat", ...now],
    ["prepare", ...now],
    ["brief", ...now],
    ["brief", ...Array(3).fill(undefined)],
  ]);
  assert.doesNotMatch(JSON.stringify(db.all("SELECT * FROM jobs")), /남은 글/);
});

test("a job goes without the core's text when it cannot be read, and not at all once cancelled", async (t) => {
  const db = new Store(":memory:");
  t.after(() => db.db.close());
  const old = { messages: [], runs: [], memory: [{ content: "지울 글" }] };
  acceptActivity(db, old);
  planAction(db, { action: "prepare", text: "여행 준비" });
  const claimed = db.claim("server")!;
  const failed = await withCore(db, claimed, () => Promise.reject(Error("x")));
  const { topic, context } = JSON.parse(failed!.request);
  assert.equal(topic, "여행 준비");
  assert.deepEqual([context.conversations, context.botMemory], [[], []]);
  // 읽는 사이에 메일 연결을 해제하면, 해제하기 전의 자료를 넘기지 않는다.
  const revoked = withCore(db, claimed, async () => {
    invalidateContext(db);
    return old;
  });
  assert.equal(await revoked, null);
  assert.equal(db.claim("server")?.id, claimed.id);
  // 혼자 쓰는 공간이 없어지면 정기 읽기도 남은 글을 버린다.
  assert.equal(acceptActivity(db, null), true);
  assert.deepEqual(activity(db).memory, []);
  // 개인 대화는 취소되지 않으므로, 읽는 사이에 지운 메일과 기억을 빼고 넘긴다.
  db.write("DELETE FROM jobs");
  remember(db, "m", "mail", "kim@example.com", "지울 메일");
  db.chat("home", "메일 온 거 있어?");
  const chat = await withCore(db, db.claim("server")!, async () => {
    db.write("DELETE FROM inputs");
    db.add("home", "assistant", "먼저 말 걸기");
    return { memory: [{ content: "남은 글" }] };
  });
  assert.doesNotMatch(JSON.stringify(chat!.context.recent), /메일 온|먼저/);
  const given = chat!.context.assistant;
  assert.deepEqual(
    [given.updates, given.botMemory[0].content],
    [[], "남은 글"],
  );
  // 본체의 글을 쓰지 않는 작업은 본체를 읽지 않는다.
  db.write("DELETE FROM jobs");
  db.enqueue("home", "news", "야구");
  const news = db.claim("server")!;
  assert.equal(await withCore(db, news, () => assert.fail()), news);
  for (const reason of ["mail", "morning"]) {
    const brief = {
      ...news,
      kind: "brief",
      request: JSON.stringify({ reason }),
    };
    assert.equal(await withCore(db, brief, () => assert.fail()), brief);
  }
  // 초안의 자료에서는 본체의 글만 바꾸고 나머지는 그대로 둔다.
  const request = JSON.stringify({
    topic: "여행",
    context: { updates: ["항공권"] },
  });
  const draft = { ...news, kind: "prepare", request };
  const written = await withCore(db, draft, async () => null);
  assert.deepEqual(JSON.parse(written!.request).context.updates, ["항공권"]);
});

test("sealed or not, text is named and cut the same way", async (t) => {
  const { core, message, run, memory, read } = fakeCore(t);
  const blocks: [string, string][] = [
    [block("받은 글", { shared: true }), label + "받은 글"],
    [block("rkz1: 이 무엇인가요"), "rkz1: 이 무엇인가요"],
    [block("😀".repeat(900)), "😀".repeat(800)],
    [
      block("가".repeat(900), { shared: true }),
      label + "가".repeat(800 - label.length),
    ],
  ];
  const prompts: [string, string][] = [
    ["  보고서 요약 \n", "보고서 요약"],
    ["정리해 줘\n\n" + note("받은 글"), "정리해 줘"],
    [note("받은 글"), label + "받은 글"],
    [note(""), ""],
    [
      "The user shared the text below from another app.",
      "The user shared the text below from another app.",
    ],
    ["rkz1: 이 무엇인가요", "rkz1: 이 무엇인가요"],
    ["가".repeat(400), "가".repeat(300)],
    [note("가".repeat(400)), label + "가".repeat(300 - label.length)],
  ];
  const notes = [
    ["기억", "기억"],
    ["나".repeat(1000), "나".repeat(900)],
  ];
  for (const stored of [(text: string) => text, seal]) {
    core.messages = blocks.map(([value]) => message(stored(value)));
    core.runs = prompts.map(([value]) => run(stored(value)));
    core.memory = notes.map(([value]) => memory(stored(value)));
    const { texts, titles, memories } = await read();
    assert.deepEqual(
      texts,
      blocks.map(([, text]) => text),
    );
    assert.deepEqual(
      titles,
      prompts.map(([, title]) => title),
    );
    assert.deepEqual(
      memories,
      notes.map(([, content]) => content),
    );
  }
});

test("a turn does not wait for a slow core", { timeout: 10000 }, async (t) => {
  const { core, message, before, read } = fakeCore(t);
  core.messages = [message(seal(block("새 글"))), message(block("평문"))];
  before("exec sleep 60");
  assert.deepEqual((await read("cmxygldzk000f58amda8vconr")).texts, ["평문"]);
});
