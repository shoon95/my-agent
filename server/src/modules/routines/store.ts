import type { SQLInputValue } from 'node:sqlite';
import { AppError, UnknownBotError } from '../../core/errors.ts';
import { localDayStart } from '../../core/time.ts';
import type { Db } from '../../infra/db.ts';
import type { ChatEvent } from '../chat/events.ts';
import type { Run } from '../runs/store.ts';
import { getSettings, quietUntil, type Settings } from '../settings/service.ts';
import { nextRunAt, parseSchedule, type Schedule } from './schedule.ts';

/**
 * 루틴 종류.
 * - task: 때가 되면 바로 지시를 보낸다.
 * - check: 때가 되면 가벼운 모델이 기억·할 일·최근 대화를 보고 지금 말할 게 있는지 먼저 판단하고, 있을 때만 보낸다.
 *   최근 RECENT_CHAT_MS 안에 사용자가 말했으면 판단하지 않고 건너뛴다.
 */
export type RoutineKind = 'task' | 'check';
const KINDS: readonly RoutineKind[] = ['task', 'check'];

/** 정해 둔 때에 봇에게 지시(instruction)를 보내는 루틴 */
export type Routine = {
  id: number;
  botId: string;
  name: string;
  kind: RoutineKind;
  instruction: string;
  schedule: Schedule;
  /** 켜면 알릴 것이 없을 때 대화에 아무것도 남기지 않는다(조용히). */
  quiet: boolean;
  enabled: boolean;
  /** 이 시각(밀리초) 뒤로는 돌지 않는다. */
  endAt: number | null;
  /** 다음에 돌 때. 꺼져 있거나 더 돌 일이 없으면 null */
  nextRunAt: number | null;
  lastRunAt: number | null;
  createdAt: number;
  updatedAt: number;
};

export type RoutineRunStatus = 'running' | 'done' | 'silent' | 'failed' | 'skipped';

/** 루틴이 한 번 돈 기록. runId는 그때 만든 대화 실행(건너뛰었거나 시작하지 못했으면 null). */
export type RoutineRun = {
  id: number;
  routineId: number;
  runId: number | null;
  status: RoutineRunStatus;
  note: string | null;
  createdAt: number;
};

/** 스케줄러가 쓰는 모양(회원 id가 붙는다) */
type Owned = Routine & { userId: number };
type Row = Omit<Owned, 'schedule' | 'quiet' | 'enabled'> &
  Record<'quiet' | 'enabled', number> & { schedule: string };

const COLS = `id, user_id AS userId, bot_id AS botId, name, kind, instruction, schedule, quiet, enabled, end_at AS endAt,
  next_run_at AS nextRunAt, last_run_at AS lastRunAt, created_at AS createdAt, updated_at AS updatedAt`;
const RUN_COLS = 'id, routine_id AS routineId, run_id AS runId, status, note, created_at AS createdAt';

function select(db: Db, where: string, ...args: SQLInputValue[]): Owned[] {
  const rows = db.prepare(`SELECT ${COLS} FROM routines WHERE ${where} ORDER BY id`).all(...args) as Row[];
  return rows.map((r) => ({
    ...r,
    schedule: JSON.parse(r.schedule),
    quiet: !!r.quiet,
    enabled: !!r.enabled,
  }));
}

/** API로 내보낼 때는 회원 id를 뺀다. */
function bare({ userId: _, ...r }: Owned): Routine {
  return r;
}

export const MAX_ROUTINES_PER_BOT = 10;
/** 한 회원이 모든 봇을 합쳐 둘 수 있는 루틴 수. 봇을 늘려도 자동 호출이 끝없이 늘지 않게 한다. */
export const MAX_ROUTINES_PER_USER = 20;
/** 회원 한 명의 루틴이 하루에 스스로 도는 횟수 기본 상한(ROUTINE_DAILY_RUN_LIMIT로 바꾼다) */
export const DEFAULT_DAILY_RUN_LIMIT = 100;
/** 조용히 루틴에서 알릴 것이 없을 때 봇이 하는 답 */
export const SILENT_REPLY = '[[조용히]]';
/** check 루틴은 사용자가 이 시간 안에 말했으면 건너뛴다(대화 중에 끼어들지 않게). */
export const RECENT_CHAT_MS = 20 * 60_000;
const MAX_NAME = 40;
const MAX_INSTRUCTION = 2000;
const KEEP_RUNS = 20;
const MAX_NOTE = 1000;

function bad(message: string): never {
  throw new AppError('invalid', 'bad_routine', message);
}

function text(v: unknown, label: string, max: number): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) bad(`${label}을(를) 넣어 주세요.`);
  if ([...s].length > max) bad(`${label}은(는) ${max}자까지예요.`);
  return s;
}

function flag(v: unknown, label: string): boolean {
  if (typeof v !== 'boolean') bad(`${label}은(는) true 또는 false예요.`);
  return v;
}

type Fields = Partial<
  Pick<Routine, 'name' | 'kind' | 'instruction' | 'schedule' | 'quiet' | 'enabled' | 'endAt'>
>;

/** 요청 본문에서 루틴 항목을 읽는다. creating이면 이름·지시·일정이 꼭 있어야 한다. */
function parseFields(raw: unknown, now: number, creating: boolean): Fields {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) bad('요청 본문은 객체여야 해요.');
  const o = raw as Record<string, unknown>;
  const f: Fields = {};
  if (creating || o.name !== undefined) f.name = text(o.name, '이름(name)', MAX_NAME);
  if (creating || o.instruction !== undefined)
    f.instruction = text(o.instruction, '지시(instruction)', MAX_INSTRUCTION);
  if (creating || o.schedule !== undefined) f.schedule = parseSchedule(o.schedule, now);
  if (o.kind !== undefined) {
    if (!KINDS.includes(o.kind as RoutineKind)) bad(`종류(kind)는 ${KINDS.join(', ')} 중 하나예요.`);
    f.kind = o.kind as RoutineKind;
  }
  if (o.quiet !== undefined) f.quiet = flag(o.quiet, 'quiet');
  if (o.enabled !== undefined) f.enabled = flag(o.enabled, 'enabled');
  if (o.endAt !== undefined) {
    if (o.endAt !== null && (!Number.isSafeInteger(o.endAt) || (o.endAt as number) <= 0))
      bad('끝나는 때(endAt)는 밀리초 정수 또는 null이에요.');
    f.endAt = o.endAt as number | null;
  }
  return f;
}

/** 한 회원의 루틴. 모든 질의에 user_id 조건이 붙는다. */
export class RoutineStore {
  private readonly db: Db;
  private readonly userId: number;
  private readonly timeZone: string;

  constructor(db: Db, userId: number, timeZone: string) {
    this.db = db;
    this.userId = userId;
    this.timeZone = timeZone;
  }

  list(botId?: string): Routine[] {
    const bot = botId ?? null;
    return select(this.db, 'user_id = ? AND (? IS NULL OR bot_id = ?)', this.userId, bot, bot).map(bare);
  }

  get(id: number): Routine | undefined {
    const [r] = select(this.db, 'id = ? AND user_id = ?', id, this.userId);
    return r && bare(r);
  }

  /**
   * 봇이 있는지는 부르는 쪽이 먼저 확인한다. 봇마다 MAX_ROUTINES_PER_BOT개, 회원 전체 MAX_ROUTINES_PER_USER개까지(넘으면 409).
   * 다음 때를 먼저 정한 뒤 한 번에 넣으므로 중간에 실패해도 반쯤 만든 행이 남지 않는다.
   */
  create(botId: string, raw: unknown, now = Date.now()): Routine {
    const f = parseFields(raw, now, true) as Fields & Pick<Routine, 'name' | 'instruction' | 'schedule'>;
    const count = this.db
      .prepare('SELECT COUNT(*) AS n, COALESCE(SUM(bot_id = ?), 0) AS bot FROM routines WHERE user_id = ?')
      .get(botId, this.userId) as { n: number; bot: number };
    if (count.bot >= MAX_ROUTINES_PER_BOT)
      throw new AppError(
        'conflict',
        'too_many_routines',
        `봇 하나에 루틴은 ${MAX_ROUTINES_PER_BOT}개까지예요.`,
      );
    if (count.n >= MAX_ROUTINES_PER_USER)
      throw new AppError(
        'conflict',
        'too_many_routines',
        `루틴은 모든 봇을 합쳐 회원 한 명당 ${MAX_ROUTINES_PER_USER}개까지예요.`,
      );
    const r = { kind: 'task' as const, quiet: false, enabled: true, endAt: null, ...f };
    const { next, enabled } = this.plan(r, now);
    const res = this.db
      .prepare(
        `INSERT INTO routines(user_id, bot_id, name, kind, instruction, schedule, quiet, enabled, end_at, next_run_at,
           created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        this.userId,
        botId,
        r.name,
        r.kind,
        r.instruction,
        JSON.stringify(r.schedule),
        +r.quiet,
        +enabled,
        r.endAt,
        next,
        now,
        now,
      );
    return this.get(Number(res.lastInsertRowid)) as Routine;
  }

  /**
   * fromBotId의 루틴을 toBotId로 꺼진 채 복사하고 넣은 개수를 돌려준다(봇 복제에 쓴다). 만들기는 create를 그대로 쓴다.
   * 봇·회원 상한에 걸리면 거기서 멈추고 넣은 만큼만 남긴다. 이미 지난 한 번 실행(once)은 다시 만들 수 없어 건너뛴다.
   */
  copyAll(fromBotId: string, toBotId: string, now = Date.now()): number {
    let copied = 0;
    for (const { name, kind, instruction, schedule, quiet, endAt } of this.list(fromBotId)) {
      try {
        this.create(toBotId, { name, kind, instruction, schedule, quiet, endAt, enabled: false }, now);
        copied++;
      } catch (e) {
        if (e instanceof AppError && e.code === 'too_many_routines') break;
        if (!(e instanceof AppError && e.code === 'bad_schedule')) throw e;
      }
    }
    return copied;
  }

  /** 준 항목만 바꾼다. 일정·켜기·끝나는 때가 바뀌면 다음 때를 지금 기준으로 다시 정한다. */
  update(id: number, raw: unknown, now = Date.now()): Routine {
    const cur = this.get(id);
    if (!cur) throw new AppError('not_found', 'not_found', '없는 루틴이에요.');
    const f = parseFields(raw, now, false);
    const replan = f.schedule !== undefined || f.enabled !== undefined || f.endAt !== undefined;
    return this.write(id, { ...cur, ...f }, replan, now);
  }

  /** 다음 때를 지금 기준으로 정한다. 꺼져 있거나 더 돌 일이 없으면 null이고 루틴도 꺼진다. */
  private plan(r: Required<Fields>, now: number): { next: number | null; enabled: boolean } {
    const next = r.enabled ? nextRunAt(r.schedule, now, this.timeZone, r.endAt) : null;
    return { next, enabled: next !== null };
  }

  /** 모든 항목을 저장한다. replan이면 다음 때를 지금 기준으로 다시 정하고, 더 돌 일이 없으면 끈다. */
  private write(
    id: number,
    r: Required<Fields> & { nextRunAt: number | null },
    replan: boolean,
    now: number,
  ): Routine {
    const { next, enabled } = replan ? this.plan(r, now) : { next: r.nextRunAt, enabled: r.enabled };
    const sched = JSON.stringify(r.schedule);
    this.db
      .prepare(
        `UPDATE routines SET name = ?, kind = ?, instruction = ?, schedule = ?, quiet = ?, enabled = ?, end_at = ?,
           next_run_at = ?, updated_at = ? WHERE id = ? AND user_id = ?`,
      )
      .run(r.name, r.kind, r.instruction, sched, +r.quiet, +enabled, r.endAt, next, now, id, this.userId);
    return this.get(id) as Routine;
  }

  remove(id: number): boolean {
    const r = this.db.prepare('DELETE FROM routines WHERE id = ? AND user_id = ?').run(id, this.userId);
    return Number(r.changes) > 0;
  }

  /** 최근 실행 기록(새것부터). 없는 루틴이면 undefined */
  history(id: number): RoutineRun[] | undefined {
    if (!this.get(id)) return undefined;
    return this.db
      .prepare(`SELECT ${RUN_COLS} FROM routine_runs WHERE routine_id = ? ORDER BY id DESC LIMIT ?`)
      .all(id, KEEP_RUNS) as RoutineRun[];
  }
}

/** 가입하면 비서에게 꺼 둔 채로 만들어 두는 예시 루틴. 사용자가 켜서 쓴다. */
export const EXAMPLE_ROUTINES = [
  {
    name: '아침 브리핑',
    instruction:
      '오늘 일정, 할 일, 기억해 둔 중요한 일을 짧게 정리해 알려 줘. 알릴 것이 없으면 조용히 넘어가.',
    schedule: { kind: 'daily', time: '08:00' },
  },
  {
    name: '알아서 확인',
    kind: 'check',
    instruction:
      '기억과 할 일, 최근 대화를 보고 지금 먼저 알려 줄 일이 있을 때만 짧게 말해 줘. 없으면 조용히 넘어가.',
    schedule: { kind: 'interval', minutes: 30 },
  },
] as const;

/** 예시 루틴을 꺼 둔 채로(quiet는 켜서) 만든다. 같은 이름의 비서 루틴이 이미 있으면 건너뛴다. */
export function seedExampleRoutines(store: RoutineStore, now = Date.now()): void {
  const names = new Set(store.list('assistant').map((r) => r.name));
  for (const ex of EXAMPLE_ROUTINES)
    if (!names.has(ex.name)) store.create('assistant', { ...ex, quiet: true, enabled: false }, now);
}

/** 모델에 보낼 글. 대화에는 지시만 남고, 모델은 예약 실행이라는 머리말과 조용히 규칙을 함께 받는다. */
export function routinePrompt(r: Pick<Routine, 'name' | 'instruction' | 'quiet'>): string {
  const quiet = `\n알릴 만한 새 내용이 없으면 다른 말 없이 정확히 ${SILENT_REPLY} 만 답한다. 있으면 평소처럼 답한다.`;
  const head = `[예약 실행: ${r.name}]\n사용자가 정해 둔 때가 되어 자동으로 보낸 지시다.${r.quiet ? quiet : ''}`;
  return `${head}\n\n${r.instruction}`;
}

/** 루틴이 쓰는 대화 서비스의 모양(ChatService가 채운다). 없는 봇이면 UnknownBotError를 던진다. */
export interface RoutineChat {
  send(
    text: string,
    listener: (e: ChatEvent) => void,
    botId: string,
    opts: { source: 'routine'; prompt: string; silentReply?: string; proactive: boolean },
  ): Promise<unknown>;
}

export type RoutineSchedulerOptions = {
  timeZone: string;
  /** 회원의 대화 서비스(봇별 차례를 지키려고 앱과 같은 것을 쓴다). 회원이 없으면 undefined */
  chat: (userId: number) => RoutineChat | undefined;
  now?: () => number;
  /** 한 회원의 루틴이 하루에 스스로 돌 수 있는 횟수(조용히 끝난 실행도 센다). 기본 100 */
  dailyRunLimit?: number;
  /** check 루틴이 지금 말할지 판단한다(true면 말한다). 없거나 실패하면 말하지 않는다. */
  judge?: (userId: number, routine: Routine) => Promise<boolean>;
  /** 회원이 지금 새 실행을 시작할 수 없으면 사람이 읽을 까닭(예: 하루 사용 한도), 아니면 null */
  blocked?: (userId: number) => string | null;
  /** 예약 실행이 blocked로 건너뛰어질 때마다 부른다. 알림을 하루 한 번으로 줄이는 일은 받는 쪽이 한다. */
  onBlocked?: (userId: number, reason: string) => void;
};

/**
 * 때가 된 루틴을 그 봇의 대화 줄에 넣어 돌린다. 모든 회원의 루틴을 본다.
 * 밀린 실행은 한 번으로 합치고, 이전 실행이 아직 돌고 있으면 건너뛴다(skipped).
 * 회원 설정을 씌운다: 조용한 시간이면 끝날 때로 미루고, 오늘 남긴 메시지가 하루 상한에 닿았으면 건너뛴다(skipped).
 * 지금 실행(runNow)은 사용자가 직접 누른 것이라 이 규칙을 씌우지 않는다.
 * 하루 사용 한도(blocked)는 모든 실행에 씌운다: 예약 실행은 조용히 건너뛰고(skipped), 지금 실행은 429 daily_limit.
 */
export class RoutineScheduler {
  private readonly db: Db;
  private readonly opts: RoutineSchedulerOptions;
  private readonly now: () => number;
  private timer: NodeJS.Timeout | undefined;
  private readonly inflight = new Set<Promise<void>>();

  constructor(db: Db, opts: RoutineSchedulerOptions) {
    this.db = db;
    this.opts = opts;
    this.now = opts.now ?? Date.now;
  }

  start(intervalMs = 60_000): void {
    this.stop();
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** 서버가 꺼져 끝나지 못한 실행 기록을 실패로 정리한다(서버가 뜰 때 한 번). 안 하면 그 루틴은 계속 건너뛴다. */
  failStale(): void {
    this.db
      .prepare(
        "UPDATE routine_runs SET status = 'failed', note = '서버가 다시 시작돼서 끝내지 못했어요.' WHERE status = 'running'",
      )
      .run();
  }

  /**
   * 때가 된 루틴을 시작한다. 실행이 끝나기를 기다리지 않고, 던지지 않는다.
   * 고르기부터 다음 때 옮기기·시작까지 await 없이 한 번에 하므로 겹친 tick이 같은 루틴을 두 번 시작하지 않는다.
   */
  async tick(): Promise<void> {
    try {
      const now = this.now();
      for (const row of select(this.db, 'enabled = 1 AND next_run_at <= ?', now)) {
        try {
          this.fire(row, now);
        } catch (e) {
          console.error(`루틴 ${row.id} 실행 실패:`, (e as Error).message);
        }
      }
    } catch (e) {
      console.error('루틴 확인 실패:', (e as Error).message);
    }
  }

  /** 지금 한 번 돌린다(일정은 그대로). 없는 루틴이면 404, 이전 실행이 돌고 있으면 409. */
  runNow(userId: number, id: number): RoutineRun {
    const [row] = select(this.db, 'id = ? AND user_id = ?', id, userId);
    if (!row) throw new AppError('not_found', 'not_found', '없는 루틴이에요.');
    if (this.busy(id)) throw new AppError('conflict', 'routine_running', '이 루틴은 아직 실행 중이에요.');
    const why = this.opts.blocked?.(userId);
    if (why) throw new AppError('too_many', 'daily_limit', why);
    return this.launch(row, this.now(), false);
  }

  /** 시작한 실행이 모두 끝날 때까지 기다린다(테스트·종료용). */
  async idle(): Promise<void> {
    while (this.inflight.size) await Promise.all([...this.inflight]);
  }

  private fire(r: Owned, now: number): void {
    const settings = getSettings(this.db, r.userId);
    const until = quietUntil(settings, now, this.opts.timeZone);
    // 조용한 시간이면 끝나는 때로 미룬다(그때 한 번 돌고 다음 때는 원래 일정대로). 끝나는 때가 endAt 뒤면 돌지 않고 넘어간다.
    if (until !== null && (r.endAt === null || until <= r.endAt)) {
      this.db
        .prepare('UPDATE routines SET next_run_at = ?, updated_at = ? WHERE id = ?')
        .run(until, now, r.id);
      return;
    }
    // 밀린 실행은 한 번으로 합치고 다음 때는 지금 기준으로 정한다. once는 한 번 돌면 끈다.
    const next = r.schedule.kind === 'once' ? null : nextRunAt(r.schedule, now, this.opts.timeZone, r.endAt);
    this.db
      .prepare('UPDATE routines SET next_run_at = ?, enabled = ?, updated_at = ? WHERE id = ?')
      .run(next, next === null ? 0 : 1, now, r.id);
    if (until !== null) return;
    const limit = this.opts.dailyRunLimit ?? DEFAULT_DAILY_RUN_LIMIT;
    const busy = this.busy(r.id);
    const over = busy ? null : this.overBudget(r.userId);
    if (busy) this.record(r.id, 'skipped', '이전 실행이 아직 끝나지 않았어요.', now);
    else if (over) this.record(r.id, 'skipped', over, now);
    else if (this.autoRunsToday(r.userId, now) >= limit)
      this.record(
        r.id,
        'skipped',
        `오늘 자동 실행 상한(${limit}번)에 닿았어요. 조용히 끝난 실행과 check 판단도 세요.`,
        now,
      );
    else if (this.overDailyMax(r.userId, settings, now)) {
      const max = settings.dailyProactiveMax;
      const note = max === 0 ? '먼저 말 걸기를 꺼 두었어요.' : `오늘 먼저 말 걸기 상한(${max}번)에 닿았어요.`;
      this.record(r.id, 'skipped', note, now);
    } else if (r.kind === 'check' && this.chattedRecently(r.userId, now))
      this.record(r.id, 'skipped', `최근 ${RECENT_CHAT_MS / 60_000}분 안에 대화해서 끼어들지 않았어요.`, now);
    // 다음 때가 없어 방금 끈 루틴(once, endAt 직전 마지막 실행)은 꺼진 채로 넘긴다. 판단 뒤 다시 볼 때 '그 사이 꺼짐'과 구분한다.
    else this.launch({ ...r, enabled: next !== null }, now, true);
  }

  /** 하루 사용 한도를 다 썼으면 그 까닭을 돌려주고 알린다(onBlocked). 아니면 null */
  private overBudget(userId: number): string | null {
    const why = this.opts.blocked?.(userId) ?? null;
    if (why) this.opts.onBlocked?.(userId, why);
    return why;
  }

  /** 사용자가 최근 RECENT_CHAT_MS 안에 직접 보낸 메시지가 있는지(어느 봇에게든) */
  private chattedRecently(userId: number, now: number): boolean {
    return !!this.db
      .prepare(
        "SELECT 1 FROM messages WHERE user_id = ? AND role = 'user' AND source = 'chat' AND created_at >= ?",
      )
      .get(userId, now - RECENT_CHAT_MS);
  }

  /** 오늘(설정 시간대 자정부터) 봇이 먼저 시작한 실행 수와 check 판단 호출 수. 답을 남겼는지와 상관없이 센다. */
  private autoRunsToday(userId: number, now: number): number {
    const since = localDayStart(now, this.opts.timeZone);
    const { n } = this.db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM runs WHERE user_id = ? AND proactive = 1 AND created_at >= ?)
              + (SELECT COUNT(*) FROM usage WHERE user_id = ? AND kind = 'check' AND created_at >= ?) AS n`,
      )
      .get(userId, since, userId, since) as { n: number };
    return n;
  }

  /**
   * 오늘(설정 시간대 자정부터) 봇이 먼저 시작한 실행이 사용자에게 메시지를 남긴 수가 상한에 닿았는지.
   * 사용자가 누른 지금 실행은 세지 않는다.
   * 잘려 나가는 루틴 실행 기록 대신 지우지 않는 대화 실행(runs)을 센다. 조용히 끝난 실행(답 없음)과 실패는 빼고,
   * 아직 도는 실행은 말할 수도 있으니 넣는다(같은 tick에 여러 루틴이 한꺼번에 상한을 넘지 않게).
   */
  private overDailyMax(userId: number, s: Settings, now: number): boolean {
    const { n } = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM runs WHERE user_id = ? AND proactive = 1 AND created_at >= ?
           AND (status IN ('queued', 'running') OR (status = 'done' AND reply_message_id IS NOT NULL))`,
      )
      .get(userId, localDayStart(now, this.opts.timeZone)) as { n: number };
    return n >= s.dailyProactiveMax;
  }

  private busy(routineId: number): boolean {
    return !!this.db
      .prepare("SELECT 1 FROM routine_runs WHERE routine_id = ? AND status = 'running'")
      .get(routineId);
  }

  /**
   * proactive: 예약된 때가 되어 돈 실행이면 true, 사용자가 누른 지금 실행이면 false.
   * 예약된 check 루틴은 먼저 판단하고(기록은 running), 말할 게 없으면 조용히(silent) 끝낸다. 지금 실행은 판단하지 않는다.
   */
  private launch(r: Owned, now: number, proactive: boolean): RoutineRun {
    this.db.prepare('UPDATE routines SET last_run_at = ? WHERE id = ?').run(now, r.id);
    const rec = this.record(r.id, 'running', null, now);
    if (!proactive || r.kind !== 'check') return this.send(r, rec.id, proactive);
    this.track(this.judgeThenSend(r, rec.id));
    return this.getRun(rec.id) as RoutineRun;
  }

  private async judgeThenSend(r: Owned, recId: number): Promise<void> {
    let speak = false;
    try {
      speak = (await this.opts.judge?.(r.userId, bare(r))) ?? false;
    } catch (e) {
      console.error(`루틴 ${r.id} 판단 실패:`, (e as Error).message);
      this.settle(recId, 'silent', `말할지 판단하지 못해서 조용히 넘어갔어요: ${(e as Error).message}`);
      return;
    }
    if (!speak) {
      this.settle(recId, 'silent', '지금은 먼저 알릴 일이 없다고 판단했어요.');
      return;
    }
    // 판단을 기다리는 사이 다른 루틴이 말했거나 사용자가 대화를 시작했거나 루틴을 껐을 수 있으니 보내기 직전에 다시 본다.
    const why = this.blockedAfterJudge(r, this.now());
    if (why) this.settle(recId, 'skipped', why);
    else this.send(r, recId, true);
  }

  /** 판단 뒤 보내면 안 되는 까닭(없으면 null). 시작할 때 본 규칙 중 판단하는 동안 바뀔 수 있는 것만 다시 본다. */
  private blockedAfterJudge(r: Owned, now: number): string | null {
    const [cur] = select(this.db, 'id = ?', r.id);
    if (!cur || cur.kind !== 'check' || (r.enabled && !cur.enabled))
      return '판단하는 동안 루틴이 바뀌거나 꺼졌어요.';
    if (this.chattedRecently(r.userId, now)) return `판단하는 동안 대화가 시작돼서 끼어들지 않았어요.`;
    // 판단 호출 자체로 한도를 넘었을 수 있다.
    const over = this.overBudget(r.userId);
    if (over) return over;
    const limit = this.opts.dailyRunLimit ?? DEFAULT_DAILY_RUN_LIMIT;
    if (this.autoRunsToday(r.userId, now) >= limit) return `오늘 자동 실행 상한(${limit}번)에 닿았어요.`;
    const settings = getSettings(this.db, r.userId);
    if (this.overDailyMax(r.userId, settings, now))
      return `오늘 먼저 말 걸기 상한(${settings.dailyProactiveMax}번)에 닿았어요.`;
    return null;
  }

  /** 실행이 끝날 때까지 idle()이 기다리게 한다. */
  private track(p: Promise<void>): void {
    const q: Promise<void> = p
      .catch((e) => console.error('루틴 실행 실패:', (e as Error).message))
      .finally(() => this.inflight.delete(q));
    this.inflight.add(q);
  }

  /** 지시를 봇의 대화 줄에 넣고, 끝나면 기록(recId)을 닫는다. */
  private send(r: Owned, recId: number, proactive: boolean): RoutineRun {
    let last: Run | undefined;
    let done: Promise<unknown>;
    try {
      const chat = this.opts.chat(r.userId);
      if (!chat) throw new Error('회원을 찾을 수 없어요.');
      done = chat.send(
        r.instruction,
        (e) => {
          if (e.type === 'run') last = e.run;
        },
        r.botId,
        {
          source: 'routine',
          prompt: routinePrompt(r),
          silentReply: r.quiet ? SILENT_REPLY : undefined,
          proactive,
        },
      );
    } catch (e) {
      const note = e instanceof UnknownBotError ? '봇을 찾을 수 없어요.' : '실행을 시작하지 못했어요.';
      console.error(`루틴 ${r.id} 시작 실패:`, (e as Error).message);
      return this.settle(recId, 'failed', note);
    }
    // send는 실행(queued)을 바로 만들고 run 이벤트를 보내므로 여기서 실행 id를 안다.
    this.db.prepare('UPDATE routine_runs SET run_id = ? WHERE id = ?').run(last?.id ?? null, recId);
    this.track(
      done.then(
        () => {
          // 마지막 run 이벤트가 실행의 끝 상태다. 답 없이 done이면 조용히 끝난 것이다.
          if (last?.status === 'done') this.settle(recId, last.replyMessageId === null ? 'silent' : 'done');
          else this.settle(recId, 'failed', last?.error ?? '실행이 끝나지 않았어요.');
        },
        (e) => {
          // 실행이 예외로 끝나도 기록을 running으로 두지 않는다(그러면 이 루틴은 서버를 다시 켤 때까지 계속 건너뛴다).
          console.error(`루틴 ${r.id} 실행 실패:`, (e as Error).message);
          try {
            this.settle(recId, 'failed', '실행하다 서버 오류가 났어요.');
          } catch {
            // 기록 저장까지 실패하면 다음 서버 시작 때 failStale이 정리한다.
          }
        },
      ),
    );
    return this.getRun(recId) as RoutineRun;
  }

  /** 기록을 남기고 루틴마다 최근 KEEP_RUNS개만 둔다(돌고 있는 기록은 지우지 않는다). */
  private record(routineId: number, status: RoutineRunStatus, note: string | null, now: number): RoutineRun {
    const r = this.db
      .prepare('INSERT INTO routine_runs(routine_id, status, note, created_at) VALUES (?, ?, ?, ?)')
      .run(routineId, status, note, now);
    this.db
      .prepare(
        `DELETE FROM routine_runs WHERE routine_id = ? AND status != 'running' AND id NOT IN
           (SELECT id FROM routine_runs WHERE routine_id = ? ORDER BY id DESC LIMIT ?)`,
      )
      .run(routineId, routineId, KEEP_RUNS);
    return this.getRun(Number(r.lastInsertRowid)) as RoutineRun;
  }

  private settle(id: number, status: RoutineRunStatus, note: string | null = null): RoutineRun {
    this.db
      .prepare('UPDATE routine_runs SET status = ?, note = ? WHERE id = ?')
      .run(status, note?.slice(0, MAX_NOTE) ?? null, id);
    return this.getRun(id) as RoutineRun;
  }

  private getRun(id: number): RoutineRun | undefined {
    return this.db.prepare(`SELECT ${RUN_COLS} FROM routine_runs WHERE id = ?`).get(id) as
      | RoutineRun
      | undefined;
  }
}
