import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { readCore } from "../src/activity";

test("a helper started in a side chat, a messenger chat or an unknown chat is never read", async (t) => {
  const dir = mkdtempSync("/tmp/assistant-helpers-");
  const { PATH } = process.env;
  t.after(() => {
    process.env.PATH = PATH;
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(dir + "/rakazo-core");
  writeFileSync(dir + "/rakazo-core/compose.yaml", "");
  writeFileSync(
    dir + "/docker",
    `#!/bin/sh\nprintf '%s' "$*" > ${dir}/query\necho '{"messages":[],"runs":[],"memory":[]}'\n`,
    { mode: 0o755 },
  );
  process.env.PATH = dir + ":" + PATH;
  const me = "00000000-0000-4000-8000-000000000001";
  assert.ok(await readCore(dir + "/personal", ".", me));
  // 읽을 대화를 고르는 앞부분은 SQLite에서도 그대로 돌아간다. 메시지와 실행은 모두 이 목록에서만 나온다.
  const query = readFileSync(dir + "/query", "utf8");
  const chats = query.slice(
    query.indexOf("WITH private"),
    query.indexOf("), recent as ("),
  );
  const db = new DatabaseSync(":memory:");
  db.exec(`create table "user"(id, "deactivatedAt");
    create table spaces(id, "createdByUserId", "deletingAt", "pausedAt");
    create table space_members("spaceId", "userId");
    create table bots(id, name, "archivedAt");
    create table chat_groups(id, name, "archivedAt");
    create table threads(id, "spaceId", "userId", "botId", "groupId", "memberUserId", "externalConversationId", "helperBotId", "sideChatOfMessageId");
    create table messages(id, "threadId");
    create table runs(id, "threadId", trigger, "sourceMessageId");
    insert into "user" values('${me}', null);
    insert into spaces values('space', '${me}', null, null);
    insert into space_members values('space', '${me}');`);
  const thread = (id: string, helper: string | null, side: string | null) =>
    db
      .prepare(
        "insert into threads values(?,'space',?,null,null,null,null,?,?)",
      )
      .run(id, me, helper, side);
  const helper = (id: string, startedIn: string | null) => {
    thread(id, "bot", null);
    if (startedIn)
      db.prepare("insert into messages values(?,?)").run(
        "card-" + id,
        startedIn,
      );
    db.prepare("insert into runs values(?,?,'helper',?)").run(
      "run-" + id,
      id,
      startedIn && "card-" + id,
    );
  };
  thread("main", null, null);
  thread("side", null, "message");
  thread("messenger", null, null);
  db.exec(
    `update threads set "externalConversationId"='chat' where id='messenger'`,
  );
  helper("from-main", "main");
  helper("from-side", "side");
  helper("from-messenger", "messenger");
  helper("from-helper", "from-side");
  helper("unknown", null);
  // 도우미 대화 안에서 이어진 실행은 어디서 시작했는지 알려 주지 않는다.
  db.exec(`insert into messages values('note', 'unknown');
    insert into runs values('later', 'unknown', 'user', 'note');`);
  assert.deepEqual(
    db
      .prepare(chats + ") select id from allowed order by id")
      .all()
      .map((row) => row.id),
    ["from-main", "main"],
  );
});
