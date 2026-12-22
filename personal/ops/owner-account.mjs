// Runs in the pinned API image, with the same auth implementation and DB role.
// Input is on stdin only. Never print DB errors, secrets, session IDs or hashes.
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import {
  constants,
  createPublicKey,
  publicEncrypt,
  randomUUID,
} from "node:crypto";
import { hashPassword, verifyPassword } from "better-auth/crypto";
const { z } = createRequire("/app/apps/api/package.json")("zod");
const { Client } = createRequire("/app/packages/db/package.json")("pg");
const db = new Client({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 5000,
});
const send = (value) => console.log(JSON.stringify(value));
const delivery = "personal_owner.delivery";
class Refused extends Error {}
function check(value, code) {
  if (!value) throw new Refused(code);
}

async function update(input) {
  const email = input.email.trim().toLowerCase();
  check(z.email().max(254).safeParse(email).success, "email");
  check(
    typeof input.password === "string" &&
      input.password.trim().length >= 8 &&
      input.password.length <= 128 &&
      !input.password.includes("\0"),
    "password",
  );
  const key = createPublicKey({
    key: Buffer.from(input.publicKey, "base64"),
    format: "der",
    type: "pkcs1",
  });
  check(
    key.asymmetricKeyType === "rsa" &&
      key.asymmetricKeyDetails.modulusLength === 4096,
    "sync",
  );
  const sealed = publicEncrypt(
    { key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
    Buffer.from(input.password),
  ).toString("base64");
  await db.query("BEGIN");
  try {
    await db.query("SET LOCAL lock_timeout = '5s'");
    const owner = await db.query(
      `
      SELECT u.email,a.id,a.password FROM "user" u
      JOIN account a ON a."userId"=u.id AND a."providerId"='credential'
      JOIN session s ON s."userId"=u.id AND s.id=$2 AND s."expiresAt">now()
      WHERE u.id=$1 AND u."serverAdmin" AND u."deactivatedAt" IS NULL
      FOR UPDATE OF u,a,s`,
      [input.owner, input.session],
    );
    check(
      owner.rowCount === 1 && owner.rows[0].email === input.before,
      "session",
    );
    const current = owner.rows[0];
    if (input.macAuthorized !== true) {
      check(
        typeof input.current === "string" &&
          input.current.length > 0 &&
          input.current.length <= 128 &&
          (await verifyPassword({
            hash: current.password,
            password: input.current,
          })),
        "current",
      );
    }
    check(
      !(
        await db.query(
          'SELECT 1 FROM "user" WHERE lower(email)=$1 AND id<>$2',
          [email, input.owner],
        )
      ).rowCount,
      "taken",
    );
    const password = await hashPassword(input.password);
    check(
      await verifyPassword({ hash: password, password: input.password }),
      "password",
    );
    await db.query(
      'UPDATE "user" SET "emailVerified"=CASE WHEN email=$1 THEN "emailVerified" ELSE false END,email=$1,"updatedAt"=now() WHERE id=$2',
      [email, input.owner],
    );
    await db.query(
      'UPDATE account SET password=$1,"updatedAt"=now() WHERE id=$2',
      [password, current.id],
    );
    // Invalidate other devices and outstanding password recovery tokens.
    await db.query('DELETE FROM session WHERE "userId"=$1 AND id<>$2', [
      input.owner,
      input.session,
    ]);
    await db.query(
      "DELETE FROM verification WHERE (identifier LIKE 'reset-password:%' AND value=$1) OR identifier=ANY($2::text[])",
      [input.owner, [current.email, email]],
    );
    await db.query(
      `INSERT INTO ${delivery}(owner_id,version,sealed) VALUES($1,$2,$3)
      ON CONFLICT(owner_id) DO UPDATE SET version=excluded.version,sealed=excluded.sealed`,
      [input.owner, randomUUID(), sealed],
    );
    await db.query("NOTIFY owner_login_changed");
    await db.query("COMMIT");
    return { ok: true, email };
  } catch (error) {
    await db.query("ROLLBACK");
    if (error.code === "23505") throw new Refused("taken");
    throw error;
  }
}

// This branch is accessible to the Mac through SSH only, never through HTTP.
async function sync(owner, lines, watch) {
  if (watch) await db.query("LISTEN owner_login_changed");
  let requested = true,
    notify;
  db.on("notification", () => {
    requested = true;
    notify?.();
  });
  do {
    if (!requested) await new Promise((resolve) => (notify = resolve));
    requested = false;
    const result = await db.query(
      `SELECT u.email,d.version,d.sealed FROM ${delivery} d JOIN "user" u ON d.owner_id=u.id WHERE d.owner_id=$1 AND u."serverAdmin" AND u."deactivatedAt" IS NULL`,
      [owner],
    );
    if (result.rowCount) {
      const row = result.rows[0];
      send(row);
      const answer = await lines.next();
      check(!answer.done && answer.value === row.version, "ack");
      await db.query(
        `DELETE FROM ${delivery} WHERE owner_id=$1 AND version=$2`,
        [owner, row.version],
      );
    }
    if (!watch) send({ done: true });
  } while (watch);
}

async function main() {
  const lines = createInterface({ input: process.stdin, terminal: false });
  try {
    const iter = lines[Symbol.asyncIterator]();
    const input = JSON.parse((await iter.next()).value);
    await db.connect();
    const mode = process.argv[1];
    if (mode === "watch") lines.on("close", () => process.exit(0));
    if (mode === "change") send(await update(input));
    else if (mode === "watch" || mode === "sync")
      await sync(input.owner, iter, mode === "watch");
    else throw new Refused("command");
  } catch (error) {
    send({ error: error instanceof Refused ? error.message : "server" });
    process.exitCode = 1;
  } finally {
    lines.close();
    await db.end().catch(() => {});
  }
}
await main();
