import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { AppError } from '../../core/errors.ts';
import type { Db } from '../../infra/db.ts';

/**
 * 비밀 보관함(봉투 암호화).
 * - 서버 키(SECRETS_KEY)는 회원별 데이터 키(DEK, 32바이트 랜덤)만 감싼다. 감싼 DEK는 user_keys에 둔다.
 * - 비밀 값은 그 회원의 DEK로 암호화해 secrets에 둔다.
 * - 둘 다 AES-256-GCM이고 매번 새 IV를 쓴다. AAD에 회원 id와 이름을 묶어 다른 행·다른 회원으로 옮기면 풀리지 않는다.
 * 값은 로그·오류·응답에 넣지 않는다. 밖으로 꺼내는 것은 reveal(봇 실행 때 헤더를 만들 때)뿐이다.
 */

/** 봉인 값 형식: 형식 1바이트 | IV 12바이트 | 인증 태그 16바이트 | 암호문 */
const FORMAT = 1;
const IV_LEN = 12;
const TAG_LEN = 16;
/** 지금 SECRETS_KEY의 버전. 키 교체를 만들 때 올린다(지금은 다른 버전의 DEK를 풀지 않는다). */
export const KEY_VERSION = 1;
/** 이 길이 이상인 값만 끝 4자를 힌트로 남긴다. 짧은 값은 4자도 큰 단서라 남기지 않는다. */
const HINT_MIN_LENGTH = 20;

/** 풀 수 없음(키가 다름, 값이 바뀜, 다른 행에서 옮겨 옴). 메시지에 값을 넣지 않는다. */
export class SealError extends Error {
  constructor() {
    super('봉인한 값을 풀 수 없어요.');
  }
}

export function seal(key: Buffer, plain: Buffer, aad: string): Buffer {
  const iv = randomBytes(IV_LEN);
  const c = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_LEN });
  c.setAAD(Buffer.from(aad, 'utf8'));
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([Buffer.of(FORMAT), iv, c.getAuthTag(), body]);
}

export function unseal(key: Buffer, sealed: Uint8Array, aad: string): Buffer {
  const b = Buffer.from(sealed);
  if (b.length < 1 + IV_LEN + TAG_LEN || b[0] !== FORMAT) throw new SealError();
  try {
    const d = createDecipheriv('aes-256-gcm', key, b.subarray(1, 1 + IV_LEN), { authTagLength: TAG_LEN });
    d.setAAD(Buffer.from(aad, 'utf8'));
    d.setAuthTag(b.subarray(1 + IV_LEN, 1 + IV_LEN + TAG_LEN));
    return Buffer.concat([d.update(b.subarray(1 + IV_LEN + TAG_LEN)), d.final()]);
  } catch {
    throw new SealError();
  }
}

/** AAD는 JSON 배열로 만들어 이름에 구분자가 들어도 경계가 섞이지 않는다. */
const dekAad = (userId: number, version: number) => JSON.stringify(['dek', userId, version]);
const secretAad = (userId: number, name: string) => JSON.stringify(['secret', userId, name]);

/** 저장한 비밀의 공개해도 되는 정보 */
export type SecretInfo = { hint: string | null };

export class Vault {
  private readonly db: Db;
  private readonly key: Buffer | undefined;

  constructor(db: Db, key: Buffer | undefined) {
    if (key && key.length !== 32) throw new Error('SECRETS_KEY는 32바이트여야 해요.');
    this.db = db;
    this.key = key;
  }

  /** 서버 키가 없으면 503 secrets_unavailable. 느린 일(DNS 확인 등)을 하기 전에 먼저 부른다. */
  assertReady(): void {
    if (!this.key)
      throw new AppError('unavailable', 'secrets_unavailable', '운영자가 SECRETS_KEY를 설정해야 해요.');
  }

  /**
   * 같은 이름이 있으면 바꾼다. 서버 키가 없으면 503 secrets_unavailable.
   * hint: false면 끝 4자도 남기지 않는다(비밀번호처럼 일부도 보이면 안 되는 값).
   */
  put(
    userId: number,
    name: string,
    value: string,
    now = Date.now(),
    opts: { hint?: boolean } = {},
  ): SecretInfo {
    const dek = this.dek(userId, now);
    const sealed = seal(dek, Buffer.from(value, 'utf8'), secretAad(userId, name));
    const hint = opts.hint !== false && value.length >= HINT_MIN_LENGTH ? value.slice(-4) : null;
    this.db
      .prepare(
        `INSERT INTO secrets(user_id, name, sealed, hint, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, name) DO UPDATE SET sealed = excluded.sealed, hint = excluded.hint, updated_at = excluded.updated_at`,
      )
      .run(userId, name, sealed, hint, now, now);
    return { hint };
  }

  /** 값을 푼다. 없으면 undefined. 봇 실행이 바깥 서비스 헤더를 만들 때만 쓴다. */
  reveal(userId: number, name: string): string | undefined {
    const row = this.db
      .prepare('SELECT sealed FROM secrets WHERE user_id = ? AND name = ?')
      .get(userId, name) as { sealed: Uint8Array } | undefined;
    if (!row) return undefined;
    return unseal(this.dek(userId), row.sealed, secretAad(userId, name)).toString('utf8');
  }

  /** 서버 키 없이도 읽는다(목록에 "설정됨"을 보여 줄 때). */
  info(userId: number, name: string): SecretInfo | undefined {
    const row = this.db
      .prepare('SELECT hint FROM secrets WHERE user_id = ? AND name = ?')
      .get(userId, name) as { hint: string | null } | undefined;
    return row && { hint: row.hint };
  }

  /** 서버 키 없이도 지울 수 있다. */
  remove(userId: number, name: string): void {
    this.db.prepare('DELETE FROM secrets WHERE user_id = ? AND name = ?').run(userId, name);
  }

  /** 회원의 DEK. 없으면 만들어 서버 키로 감싸 저장한다. */
  private dek(userId: number, now = Date.now()): Buffer {
    this.assertReady();
    const key = this.key as Buffer;
    const row = this.db
      .prepare('SELECT key_version, wrapped_dek FROM user_keys WHERE user_id = ?')
      .get(userId) as { key_version: number; wrapped_dek: Uint8Array } | undefined;
    if (!row) {
      const dek = randomBytes(32);
      this.db
        .prepare('INSERT INTO user_keys(user_id, key_version, wrapped_dek, created_at) VALUES (?, ?, ?, ?)')
        .run(userId, KEY_VERSION, seal(key, dek, dekAad(userId, KEY_VERSION)), now);
      return dek;
    }
    try {
      if (row.key_version !== KEY_VERSION) throw new SealError();
      return unseal(key, row.wrapped_dek, dekAad(userId, row.key_version));
    } catch {
      throw new AppError(
        'unavailable',
        'secrets_key_mismatch',
        'SECRETS_KEY가 비밀을 저장할 때와 달라 열 수 없어요. 운영자가 원래 키를 넣어야 해요.',
      );
    }
  }
}
