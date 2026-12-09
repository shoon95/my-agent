import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { AppError } from '../../core/errors.ts';
import type { Db } from '../../infra/db.ts';
import type { OwnedRoutine } from './store.ts';

/**
 * 웹훅 트리거. 바깥 서비스(GitHub 등)가 POST /v1/hooks/:hookId로 일을 알리면 루틴을 한 번 돌린다.
 * - 서명: 본문 원래 바이트의 HMAC-SHA256을 `sha256=<hex>`로 X-Hub-Signature-256(GitHub) 또는 X-Signature-256에 싣는다.
 * - 모르는 id, 서명 없음·틀림은 모두 같은 401로 답해 루틴이 있는지 알 수 없게 한다.
 * - 필터에 맞지 않으면 모델을 부르지 않는다. 같은 delivery는 한 번만, 루틴 하나는 1시간에 HOURLY_HOOK_RUNS번까지 돈다.
 */

/** 필드 조건: 페이로드의 점 경로(예: pull_request.base.ref) 값이 equals 중 하나여야 한다. */
export type HookCondition = { path: string; equals: string[] };
/** events가 비면 모든 이벤트. conditions는 모두 맞아야 통과한다. */
export type HookFilter = { events: string[]; conditions: HookCondition[] };

export type DeliveryResult = 'run' | 'ignored' | 'duplicate' | 'limited' | 'skipped' | 'rejected';
/** 웹훅을 한 번 받은 기록 */
export type Delivery = Record<'deliveryId' | 'event' | 'note', string | null> & {
  id: number;
  result: DeliveryResult;
  receivedAt: number;
};

/** 웹훅 하나가 실행에 넘기는 것. headline은 대화에 남길 한 줄, material은 모델에게 바깥 글로 보일 자료다. */
export type HookEvent = { headline: string; material: string };

/** 본문 상한(GitHub 페이로드 대부분이 들어가는 크기) */
export const MAX_HOOK_BODY = 256 * 1024;
/** 루틴 하나가 1시간에 웹훅으로 돌 수 있는 횟수 */
export const HOURLY_HOOK_RUNS = 20;
/** 루틴마다 남기는 수신 기록 수 */
export const KEEP_DELIVERIES = 50;
const HOUR = 60 * 60_000;
const MAX_EVENTS = 20;
const MAX_CONDITIONS = 10;
const MAX_EQUALS = 20;
const MAX_VALUE = 200;
const EVENT = /^[A-Za-z0-9_.-]{1,64}$/;
const PATH = /^[A-Za-z0-9_-]{1,40}(\.[A-Za-z0-9_-]{1,40}){0,7}$/;
/** 바깥 글로 붙일 원문 길이 */
const MAX_RAW = 2000;
const HOOK_ID = /^wh_[A-Za-z0-9_-]{32}$/;

/** 추측할 수 없는 공개 id(24바이트) */
export const newHookId = () => `wh_${randomBytes(24).toString('base64url')}`;
/** 서명 비밀(32바이트) */
export const newHookSecret = () => randomBytes(32).toString('base64url');
/** 비밀 보관함에서 쓰는 이름 */
export const hookSecretName = (routineId: number) => `routine-hook:${routineId}`;

function bad(message: string): never {
  throw new AppError('invalid', 'bad_routine', message);
}

function strings(v: unknown, label: string, max: number, ok: (s: string) => boolean): string[] {
  if (!Array.isArray(v) || v.length > max || !v.every((s) => typeof s === 'string' && ok(s)))
    bad(`${label}은(는) 조건에 맞는 문자열 ${max}개까지예요.`);
  return [...new Set(v as string[])];
}

/** 요청으로 받은 필터를 검사한다. 빠진 항목은 빈 목록이다. 틀리면 400 bad_routine. */
export function parseHookFilter(raw: unknown): HookFilter {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) bad('필터(filter)는 객체예요.');
  const o = raw as Record<string, unknown>;
  const extra = Object.keys(o).filter((k) => k !== 'events' && k !== 'conditions');
  if (extra.length) bad(`필터에 모르는 항목이 있어요: ${extra.join(', ')}`);
  const events = strings(o.events ?? [], '이벤트(events)', MAX_EVENTS, (s) => EVENT.test(s));
  const list = o.conditions ?? [];
  if (!Array.isArray(list) || list.length > MAX_CONDITIONS)
    bad(`조건(conditions)은 ${MAX_CONDITIONS}개까지예요.`);
  const conditions = list.map((c) => {
    const { path, equals, ...rest } = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
    if (typeof path !== 'string' || !PATH.test(path) || Object.keys(rest).length)
      bad("조건은 {path: 'pull_request.base.ref' 같은 점 경로, equals: [값…]} 모양이에요.");
    const values = strings(equals, '조건 값(equals)', MAX_EQUALS, (s) => [...s].length <= MAX_VALUE);
    if (!values.length) bad('조건 값(equals)을 하나 이상 넣어 주세요.');
    return { path, equals: values };
  });
  return { events, conditions };
}

/** 점 경로의 값. 자기 속성만 따라간다(__proto__ 같은 이름이 프로토타입으로 새지 않게). */
function at(v: unknown, path: string): unknown {
  for (const k of path.split('.')) {
    if (!v || typeof v !== 'object' || !Object.hasOwn(v, k)) return undefined;
    v = (v as Record<string, unknown>)[k];
  }
  return v;
}

export function matchesFilter(f: HookFilter, event: string, payload: unknown): boolean {
  if (f.events.length && !f.events.includes(event)) return false;
  return f.conditions.every((c) => {
    const v = at(payload, c.path);
    return ['string', 'number', 'boolean'].includes(typeof v) && c.equals.includes(String(v));
  });
}

/** `sha256=<hex>` 서명이 본문과 맞는지. 길이가 같을 때만 timingSafeEqual로 비교한다. */
export function signatureOk(secret: string, body: Buffer, header: string | undefined): boolean {
  const m = /^sha256=([0-9a-f]{64})$/i.exec(header?.trim() ?? '');
  if (!m) return false;
  const want = createHmac('sha256', secret).update(body).digest();
  return timingSafeEqual(want, Buffer.from(m[1] as string, 'hex'));
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

function clip(s: string, max: number): string {
  const chars = [...s];
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : s;
}

/** 한 줄로 줄인 짧은 값(문자열·숫자만) */
function field(v: unknown): string | undefined {
  if (typeof v !== 'string' && typeof v !== 'number') return undefined;
  return clip(String(v).replace(/\s+/g, ' ').trim(), MAX_VALUE) || undefined;
}

/**
 * 페이로드에서 이벤트 이름, action, 저장소, PR·이슈(번호·제목·주소·상태), 보낸 사람만 뽑고 나머지 원문은 MAX_RAW자로 자른다.
 * 모두 바깥 서비스가 쓴 글이라 material은 바깥 글 표시 안에만 넣는다.
 */
export function hookEvent(event: string, payload: unknown): HookEvent {
  const item = at(payload, 'pull_request') ?? at(payload, 'issue');
  const label = at(payload, 'pull_request') ? 'PR' : '이슈';
  const num = field(at(item, 'number'));
  const repo = field(at(payload, 'repository.full_name'));
  const action = field(at(payload, 'action'));
  const lines = [
    `이벤트: ${field(event) ?? '(없음)'}`,
    action && `action: ${action}`,
    repo && `저장소: ${repo}`,
    num && `${label} #${num}: ${field(at(item, 'title')) ?? ''}`,
    num && field(at(item, 'html_url')) && `주소: ${field(at(item, 'html_url'))}`,
    num && field(at(item, 'state')) && `상태: ${field(at(item, 'state'))}`,
    field(at(payload, 'sender.login')) && `보낸 사람: ${field(at(payload, 'sender.login'))}`,
    `원문(앞 ${MAX_RAW}자까지): ${clip(JSON.stringify(payload) ?? '', MAX_RAW)}`,
  ];
  const where = repo && num ? `${repo} #${num}` : repo;
  return {
    headline: [field(event), action, where].filter(Boolean).join(' · '),
    material: lines.filter(Boolean).join('\n'),
  };
}

/** 바깥 글 경계 표시. 호출마다 새 무작위 값이라 자료 안에 닫는 표시를 넣어 경계를 흉내 낼 수 없다. */
export function fenceTags(material: string): { open: string; close: string } {
  let tag = '';
  do tag = randomBytes(16).toString('hex');
  while (material.includes(tag));
  return { open: `<바깥글-${tag}>`, close: `</바깥글-${tag}>` };
}

/** 본문을 JSON으로 읽는다. GitHub의 form 형식(payload=…)도 받는다. 읽지 못하면 undefined. */
function parsePayload(body: Buffer, contentType: string | undefined): unknown {
  let text = body.toString('utf8');
  if (contentType?.startsWith('application/x-www-form-urlencoded'))
    text = new URLSearchParams(text).get('payload') ?? '';
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const DELIVERY_COLS = 'id, delivery_id AS deliveryId, event, result, note, received_at AS receivedAt';

/** 최근 수신 기록(새것부터) */
export function listDeliveries(db: Db, routineId: number): Delivery[] {
  return db
    .prepare(`SELECT ${DELIVERY_COLS} FROM webhook_deliveries WHERE routine_id = ? ORDER BY id DESC LIMIT ?`)
    .all(routineId, KEEP_DELIVERIES) as Delivery[];
}

export type HookDeps = {
  db: Db;
  now: () => number;
  /** hook id로 루틴(회원 id 포함)을 찾는다. */
  find: (hookId: string) => OwnedRoutine | undefined;
  /** 루틴의 서명 비밀. 없으면 undefined */
  secret: (userId: number, routineId: number) => string | undefined;
  /** 실행을 시작한다(기다리지 않는다). 예약 실행 규칙에 걸려 못 하면 그 까닭 */
  run: (routine: OwnedRoutine, event: HookEvent, now: number) => string | null;
};

export type HookReply = { status: number; body: unknown };

const reply = (status: number, body: unknown): HookReply => ({ status, body });
const DENY = reply(401, { error: { code: 'unauthorized', message: '서명을 확인할 수 없어요.' } });

/**
 * 웹훅 하나를 처리하고 답을 정한다. 본문을 읽은 뒤로는 await 없이 한 번에 하므로 같은 delivery가 동시에 와도 한 번만 돈다.
 * 답과 기록에 비밀·서명 값을 넣지 않는다.
 */
export function receiveHook(deps: HookDeps, hookId: string, h: IncomingHttpHeaders, body: Buffer): HookReply {
  const r = HOOK_ID.test(hookId) ? deps.find(hookId) : undefined;
  const secret = r?.webhook && deps.secret(r.userId, r.id);
  if (!r?.webhook) return DENY;
  const now = deps.now();
  const event = clip(one(h['x-github-event']) ?? '', 64);
  const deliveryId = clip(
    one(h['x-github-delivery']) ?? one(h['x-delivery-id']) ?? createHash('sha256').update(body).digest('hex'),
    100,
  );
  const log = (result: DeliveryResult, note: string | null = null) => {
    deps.db
      .prepare(
        `INSERT INTO webhook_deliveries(routine_id, delivery_id, event, result, note, received_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(r.id, deliveryId, event || null, result, note, now);
    // 최근 KEEP_DELIVERIES개만 남기되, 1시간 상한을 세는 지난 1시간의 run 기록은 지우지 않는다.
    deps.db
      .prepare(
        `DELETE FROM webhook_deliveries WHERE routine_id = ? AND NOT (result = 'run' AND received_at > ?)
           AND id NOT IN (SELECT id FROM webhook_deliveries WHERE routine_id = ? ORDER BY id DESC LIMIT ?)`,
      )
      .run(r.id, now - HOUR, r.id, KEEP_DELIVERIES);
  };
  const sig = one(h['x-hub-signature-256']) ?? one(h['x-signature-256']);
  if (!secret || !signatureOk(secret, body, sig)) {
    log('rejected', '서명이 없거나 맞지 않아요.');
    return DENY;
  }
  // 이미 돌았거나 필터로 거른 delivery만 중복으로 본다. 상한·조용한 시간으로 못 돈 것은 다시 보내면 돈다.
  const seen = deps.db
    .prepare(
      "SELECT 1 FROM webhook_deliveries WHERE routine_id = ? AND delivery_id = ? AND result IN ('run', 'ignored')",
    )
    .get(r.id, deliveryId);
  if (seen) {
    log('duplicate');
    return reply(200, { duplicate: true });
  }
  const payload = parsePayload(body, one(h['content-type']));
  if (payload === undefined) {
    log('rejected', '본문이 JSON이 아니에요.');
    return reply(400, { error: { code: 'bad_json', message: '본문이 JSON이 아니에요.' } });
  }
  if (event === 'ping') {
    log('ignored', 'ping');
    return reply(200, { ok: true });
  }
  if (!r.enabled || (r.endAt !== null && now > r.endAt)) {
    log('skipped', '루틴이 꺼져 있거나 끝나는 때가 지났어요.');
    return reply(202, { skipped: true });
  }
  if (!matchesFilter(r.webhook, event, payload)) {
    log('ignored', '필터에 맞지 않아요.');
    return reply(202, { ignored: true });
  }
  const { n } = deps.db
    .prepare(
      "SELECT COUNT(*) AS n FROM webhook_deliveries WHERE routine_id = ? AND result = 'run' AND received_at > ?",
    )
    .get(r.id, now - HOUR) as { n: number };
  if (n >= HOURLY_HOOK_RUNS) {
    const message = `이 루틴은 1시간에 ${HOURLY_HOOK_RUNS}번까지 웹훅으로 돌아요.`;
    log('limited', message);
    return reply(429, { error: { code: 'too_many', message } });
  }
  const why = deps.run(r, hookEvent(event, payload), now);
  if (why) {
    log('skipped', why);
    return reply(202, { skipped: true });
  }
  log('run');
  return reply(202, { accepted: true });
}
