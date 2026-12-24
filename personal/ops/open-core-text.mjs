// 본체 API 이미지 안에서 실행한다. 개인 비서가 SQL로 읽은 본체의 암호문을 본체의 암호 함수로 푼다.
// 표준 입력: [{table, column, rowId, owner, space, value}]. src/core-text.ts가 보낸다.
// 표준 출력: 같은 순서의 글. 풀리지 않는 것은 null이고, 있는 열쇠가 풀리지 않아 지금만 못 읽는 것은 false다.
// DB에서는 잠긴 열쇠만 읽고, 오류 내용은 출력하지 않는다.
// 자주 부르므로 본체 전체(@rakazo/db)가 아니라 암호와 열쇠 파일만 불러온다.
import { createRequire, registerHooks } from "node:module";
import { json } from "node:stream/consumers";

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

async function open(cells) {
  const core = import.meta.resolve("@rakazo/db");
  const load = (file) => import(new URL(`./encryption/${file}.ts`, core));
  const { ciphertextKeyId, decryptText } = await load("content-crypto");
  const { LocalKeyProvider, PgSpaceKeyStore, masterKeysFromEnv } =
    await load("content-keys");
  const db = new (createRequire(core)("pg").Client)({
    connectionString: process.env.DATABASE_URL,
    options: "-c default_transaction_read_only=on",
  });
  await db.connect();
  const store = new PgSpaceKeyStore(db);
  const master = new LocalKeyProvider(masterKeysFromEnv());
  const keys = new Map();
  for (const id of new Set(cells.map(({ value }) => ciphertextKeyId(value)))) {
    const stored = await store.byId(id);
    // 공간을 지우면 열쇠도 없다.
    if (!stored) continue;
    // 옛 마스터 열쇠가 설정에서 빠지면 그 열쇠로 잠근 것만 풀리지 않는다. 나머지는 읽는다.
    const key = await master.unwrap(stored, stored).catch(() => null);
    keys.set(id, { ...stored, key });
  }
  return cells.map(({ value, space, ...location }) => {
    const key = keys.get(ciphertextKeyId(value));
    if (key?.spaceId !== space) return null;
    if (!key.key) return false;
    try {
      return decryptText(key, location, value);
    } catch {
      return null;
    }
  });
}
try {
  const texts = await open(await json(process.stdin));
  process.stdout.write(JSON.stringify(texts), () => process.exit());
} catch {
  process.exit(1);
}
