// Run with the account helper in the pinned API image, using only temp tables.
import assert from "node:assert/strict";
import { generateKeyPairSync, privateDecrypt } from "node:crypto";
await db.connect();
try {
  await db.query("SET search_path TO pg_temp");
  assert.equal(delivery, "pg_temp.delivery");
  await db.query(`
   CREATE TEMP TABLE "user" (id text PRIMARY KEY,email text UNIQUE,"emailVerified" boolean,"serverAdmin" boolean,"updatedAt" timestamp,"deactivatedAt" timestamp);
   CREATE TEMP TABLE account (id text PRIMARY KEY,"userId" text,password text,"providerId" text,"updatedAt" timestamp);
   CREATE TEMP TABLE session (id text PRIMARY KEY,"userId" text,"expiresAt" timestamp);
   CREATE TEMP TABLE verification(identifier text,value text);
   CREATE TEMP TABLE delivery(owner_id text PRIMARY KEY,version uuid,sealed text);
   CREATE TEMP TABLE bots(id text,"userId" text);
   CREATE TEMP TABLE messages(id text,"userId" text);
   INSERT INTO "user" VALUES('owner','old@example.org',true,true,now(),null),('other','used@example.org',true,false,now(),null);
   INSERT INTO session VALUES ('here','owner',now()+interval '1 hour'),('there','owner',now()+interval '1 hour'),('guest','other',now()+interval '1 hour');
   INSERT INTO bots VALUES ('a','owner'),('b','owner');
   INSERT INTO messages VALUES ('m','owner');
  `);
  const old = randomUUID();
  await db.query(
    "INSERT INTO account VALUES('c','owner',$1,'credential',now())",
    [await hashPassword(old)],
  );
  const keys = generateKeyPairSync("rsa", { modulusLength: 4096 });
  const publicKey = keys.publicKey
    .export({ type: "pkcs1", format: "der" })
    .toString("base64");
  const base = {
    owner: "owner",
    session: "here",
    before: "old@example.org",
    email: "Fresh@example.org",
    current: old,
    password: "마이테스트" + randomUUID(),
    publicKey,
  };
  for (const [fields, error] of [
    [{ email: "abc" }, "email"],
    [{ password: "short" }, "password"],
    [{ current: "incorrect" }, "current"],
    [{ session: "guest" }, "session"],
    [{ owner: "other" }, "session"],
    [{ email: "USED@example.org" }, "taken"],
  ]) {
    await assert.rejects(
      update({ ...base, ...fields }),
      (e) => e.message === error,
    );
  }
  await db.query("ALTER TABLE delivery ADD CONSTRAINT reject CHECK(false)");
  await assert.rejects(update(base));
  assert.equal((await db.query("select id from session")).rowCount, 3);
  await db.query("ALTER TABLE delivery DROP CONSTRAINT reject");
  const first = await update({ ...base, macAuthorized: true, current: "" });
  assert.equal(first.email, "fresh@example.org");
  const row = async () =>
    (
      await db.query(
        'select u.id,u.email,u."emailVerified",a.password,d.sealed,d.version from "user" u join account a on a."userId"=u.id join delivery d on u.id=d.owner_id',
      )
    ).rows[0];
  const firstRow = await row();
  assert.equal(firstRow.id, "owner");
  assert.equal(firstRow.emailVerified, false);
  assert.equal(
    await verifyPassword({ hash: firstRow.password, password: old }),
    false,
  );
  assert.equal(
    await verifyPassword({ hash: firstRow.password, password: base.password }),
    true,
  );
  assert.equal(
    privateDecrypt(
      { key: keys.privateKey, oaepHash: "sha256" },
      Buffer.from(firstRow.sealed, "base64"),
    ).toString(),
    base.password,
  );
  assert.equal(
    (await db.query("select id from session where id in ('guest','here')"))
      .rowCount,
    2,
  );
  assert.equal(
    (await db.query("select 1 from session where id='there'")).rowCount,
    0,
  );
  const next = {
    ...base,
    before: first.email,
    email: "mobile@example.org",
    password: randomUUID(),
    current: base.password,
  };
  await update(next);
  const second = await row();
  assert.notEqual(firstRow.version, second.version);
  assert.equal(second.email, next.email);
  assert.equal(
    await verifyPassword({ hash: second.password, password: next.password }),
    true,
  );
  assert.equal(
    (
      await db.query(
        'select 1 from bots b join messages m using ("userId") join "user" u on u.id=m."userId" where u.email=$1',
        [next.email],
      )
    ).rowCount,
    2,
  );
  assert.equal(
    (
      await db.query("delete from delivery where version=$1", [
        firstRow.version,
      ])
    ).rowCount,
    0,
  );
  assert.equal((await db.query("select 1 from delivery")).rowCount, 1);
  console.log(
    "PASS temporary tables: reauthentication, collisions, failed commit, owner and data continuity, sessions, encrypted delivery, replay and mobile update",
  );
} finally {
  await db.end();
}
