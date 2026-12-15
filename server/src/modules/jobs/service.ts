/**
 * 개발 작업: 봇이 프로젝트에 맡긴 일. 프로젝트에 붙은 작업자(회원의 컴퓨터) 중 일을 받을 수 있고 한가한 작업자에게 보낸다.
 * 흐름: queued(작업자 없음) → 배정(queued + workerId, 받기를 기다림) → accept → running → done·failed. 회원은 언제든 cancelled.
 * 맡은 작업자가 꺼지면 다른 작업자가 resume으로 이어받는다(최대 MAX_TAKEOVERS번).
 * 상태는 DB에만 있어서 서버가 다시 떠도 그대로다: running 작업은 작업자가 다시 붙으면 다시 보내고,
 * 작업자가 꺼짐(마지막 하트비트에서 90초)이 되면 sweep이 다른 작업자에게 넘긴다.
 */
import { AppError } from '../../core/errors.ts';
import type { Db } from '../../infra/db.ts';
import type { Message } from '../messages/store.ts';
import { SWEEP_MS, type WorkerAuth, type Workers } from '../workers/service.ts';

/** 한 회원의 끝나지 않은 작업 수 상한 */
export const MAX_ACTIVE_JOBS = 10;
/** 작업자 한 대가 동시에 맡는 작업 수 */
export const MAX_PER_WORKER = 1;
/** 배정한 뒤 이 시간 안에 accept가 없으면 다른 작업자에게 넘긴다(이어받기 횟수에는 세지 않는다). */
export const ACCEPT_MS = 60_000;
/** 맡은 작업자가 꺼져 다른 작업자가 이어받을 수 있는 횟수. 넘으면 실패로 끝낸다. */
export const MAX_TAKEOVERS = 2;
/** accept 시간 초과가 이만큼 쌓이면 실패로 끝낸다(작업을 받지 못하는 작업자에게 끝없이 다시 보내지 않게). */
export const MAX_NO_ACCEPT = 3;

export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

export type Job = {
  id: number;
  projectId: number;
  /** 맡긴 봇. 결과는 이 봇의 대화에 남는다. */
  botId: string;
  title: string;
  instruction: string;
  status: JobStatus;
  /** 작업 브랜치(agent/job-<id>). 이어받은 작업자는 이 브랜치에서 이어 간다. */
  branch: string;
  /** 지금(끝났으면 마지막으로) 맡은 작업자. queued에 값이 있으면 accept를 기다리는 중이다. */
  workerId: number | null;
  offeredAt: number | null;
  /** 처음 accept한 때. 있으면 다음 배정은 resume이다. */
  acceptedAt: number | null;
  takeovers: number;
  progressAt: number | null;
  note: string | null;
  sha: string | null;
  summary: string | null;
  prUrl: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
};

/** 작업자에게 보낸 한 번. endReason: done, failed, cancelled, no_accept(시간 초과), offline(꺼짐), lost(작업자 지움) */
export type JobAttempt = {
  id: number;
  workerId: number | null;
  offeredAt: number;
  acceptedAt: number | null;
  endedAt: number | null;
  endReason: string | null;
};

/** 작업자 스트림의 job 이벤트. resume이면 브랜치를 받아 이어서 한다. attempt는 몇 번째로 보내는지(1부터). */
export type JobOffer = {
  id: number;
  repo: { name: string; url: string; rules: string };
  branch: string;
  title: string;
  instruction: string;
  resume: boolean;
  attempt: number;
};

export type JobProject = { id: number; name: string; repo: string; rules: string };

type Row = Job & { userId: number };

const COLS = `id, user_id AS userId, project_id AS projectId, bot_id AS botId, title, instruction, status, branch,
  worker_id AS workerId, offered_at AS offeredAt, accepted_at AS acceptedAt, takeovers, progress_at AS progressAt,
  note, sha, summary, pr_url AS prUrl, error, created_at AS createdAt, updated_at AS updatedAt`;
const ACTIVE = "status IN ('queued', 'running')";

export type JobDeps = {
  now: () => number;
  workers: Pick<Workers, 'send' | 'online' | 'available'>;
  /** 회원 이벤트 채널로 보낸다. */
  publish: (userId: number, type: string, data: unknown) => void;
  /** 끝난 작업(done·failed)의 결과 글을 맡긴 봇의 대화에 남기고 알린다. 남긴 메시지를 돌려준다. */
  report: (userId: number, job: Job, text: string) => Message | undefined | Promise<Message | undefined>;
};

/** 모든 회원의 작업. 작업자 요청은 회원을 모르고 오므로 회원별로 나누지 않고, 질의마다 user_id를 건다. */
export class Jobs {
  private readonly db: Db;
  private readonly d: JobDeps;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(db: Db, deps: JobDeps) {
    this.db = db;
    this.d = deps;
  }

  /** 최근 작업부터 limit개(1~100, 기본 50) */
  list(userId: number, limit = 50): Job[] {
    const n = Math.min(Math.max(Math.trunc(limit) || 50, 1), 100);
    const rows = this.db
      .prepare(`SELECT ${COLS} FROM jobs WHERE user_id = ? ORDER BY id DESC LIMIT ?`)
      .all(userId, n) as Row[];
    return rows.map(view);
  }

  get(userId: number, id: number): Job | undefined {
    const [r] = this.select('user_id = ? AND id = ?', userId, id);
    return r && view(r);
  }

  attempts(userId: number, id: number): JobAttempt[] {
    if (!this.get(userId, id)) return [];
    return this.db
      .prepare(
        `SELECT id, worker_id AS workerId, offered_at AS offeredAt, accepted_at AS acceptedAt, ended_at AS endedAt,
         end_reason AS endReason FROM job_attempts WHERE job_id = ? ORDER BY id`,
      )
      .all(id) as JobAttempt[];
  }

  /** 프로젝트마다 붙은 컴퓨터 수와 지금 일을 받을 수 있는 수(봇의 job_list가 보여 준다) */
  projects(userId: number): { name: string; workers: number; available: number }[] {
    const rows = this.db
      .prepare('SELECT id, name FROM projects WHERE user_id = ? ORDER BY name COLLATE NOCASE, id')
      .all(userId) as { id: number; name: string }[];
    return rows.map((p) => {
      const ids = this.projectWorkers(p.id);
      return {
        name: p.name,
        workers: ids.length,
        // 실제 배정(pick)과 같은 기준: 켜져 있고 맡은 작업이 컴퓨터당 상한보다 적다.
        available: ids.filter((w) => this.d.workers.available(w) && this.busy(w) < MAX_PER_WORKER).length,
      };
    });
  }

  /**
   * {project(이름 또는 id), title, instruction}을 검사한다(만들지는 않는다).
   * 봇 도구는 승인을 묻기 전에 이것으로 거르고, 돌려준 프로젝트 이름·저장소를 승인 카드에 보여 준다.
   */
  prepare(userId: number, raw: unknown): { project: JobProject; title: string; instruction: string } {
    const { project: p, title, instruction } = input(raw);
    const where = typeof p === 'number' ? 'id = ?' : 'name = ? COLLATE NOCASE';
    const project = this.db
      .prepare(`SELECT id, name, repo, rules FROM projects WHERE user_id = ? AND ${where}`)
      .get(userId, typeof p === 'number' ? p : String(p ?? '').trim()) as JobProject | undefined;
    if (!project)
      throw invalid('unknown_project', `없는 프로젝트예요: ${String(p)}. job_list로 확인해 주세요.`);
    if (!this.projectWorkers(project.id).length)
      throw invalid('no_workers', `${project.name}에 맡을 컴퓨터가 없어요. 앱에서 컴퓨터를 붙여 주세요.`);
    const f = {
      project,
      title: text(title, 'title', 80),
      instruction: text(instruction, 'instruction', 8000),
    };
    const n = this.db.prepare(`SELECT COUNT(*) AS n FROM jobs WHERE user_id = ? AND ${ACTIVE}`).get(userId);
    if ((n as { n: number }).n >= MAX_ACTIVE_JOBS)
      throw new AppError('conflict', 'job_limit', `끝나지 않은 작업은 ${MAX_ACTIVE_JOBS}개까지예요.`);
    return f;
  }

  /**
   * 작업을 만들고 바로 배정해 본다. 맞는 작업자가 없으면 queued로 기다린다.
   * approved: 승인 카드에 보인 프로젝트·저장소 주소. 그 뒤 바뀌었으면 409 project_changed(다시 승인받는다).
   * 작업이 끝나기 전에는 프로젝트의 저장소 주소를 바꿀 수 없어(ProjectStore.update) 대기·이어받기도 같은 주소를 쓴다.
   */
  create(userId: number, botId: string, raw: unknown, approved?: { projectId: number; repo: string }): Job {
    const f = this.prepare(userId, raw);
    if (approved && (approved.projectId !== f.project.id || approved.repo !== f.project.repo))
      throw new AppError(
        'conflict',
        'project_changed',
        '승인한 뒤 프로젝트의 저장소 주소가 바뀌었어요. 바뀐 주소로 다시 맡겨 주세요.',
      );
    const now = this.d.now();
    const id = this.tx(() => {
      const r = this.db
        .prepare(
          `INSERT INTO jobs(user_id, project_id, bot_id, title, instruction, status, branch, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'queued', '', ?, ?)`,
        )
        .run(userId, f.project.id, botId, f.title, f.instruction, now, now);
      const id = Number(r.lastInsertRowid);
      this.db.prepare('UPDATE jobs SET branch = ? WHERE id = ?').run(`agent/job-${id}`, id);
      return id;
    });
    this.changed(userId, id);
    this.assignQueued();
    return this.get(userId, id) as Job;
  }

  /** 회원이 작업을 멈춘다. 맡은 작업자에게 job_cancel을 보낸다. 이미 끝난 작업은 409. */
  cancel(userId: number, id: number): Job {
    const [r] = this.select('user_id = ? AND id = ?', userId, id);
    if (!r) throw notFound();
    if (r.status !== 'queued' && r.status !== 'running')
      throw new AppError('conflict', 'job_closed', '이미 끝난 작업이에요.');
    this.close(r, 'cancelled', {}, 'cancelled');
    if (r.workerId !== null) this.d.workers.send(r.workerId, 'job_cancel', { id });
    this.assignQueued();
    return this.get(userId, id) as Job;
  }

  /** 작업자가 배정받은 작업을 받는다. 이미 받은 작업이면 그대로 둔다(다시 붙어서 다시 받은 경우). */
  accept(auth: WorkerAuth, id: number, raw: unknown = {}): { ok: true } {
    const r = this.mine(auth, id, input(raw).attempt);
    if (r.status === 'running') return { ok: true };
    const now = this.d.now();
    this.tx(() => {
      this.set(id, { status: 'running', accepted_at: r.acceptedAt ?? now });
      this.db
        .prepare('UPDATE job_attempts SET accepted_at = ? WHERE job_id = ? AND ended_at IS NULL')
        .run(now, id);
    });
    this.changed(auth.userId, id);
    return { ok: true };
  }

  /** 진행 기록. push한 커밋 sha를 남기면 이어받은 작업자가 어디까지 했는지 안다. */
  progress(auth: WorkerAuth, id: number, raw: unknown): { ok: true } {
    const { attempt, note, sha } = input(raw);
    const r = this.mine(auth, id, attempt, true);
    this.set(id, {
      progress_at: this.d.now(),
      note: note === undefined ? r.note : text(note, 'note', 500),
      sha: commitSha(sha, r.sha),
    });
    this.changed(auth.userId, id);
    return { ok: true };
  }

  /** 끝남. 맡긴 봇의 대화에 결과를 남긴다. */
  done(auth: WorkerAuth, id: number, raw: unknown): { ok: true } {
    const { attempt, summary, prUrl, sha } = input(raw);
    const r = this.mine(auth, id, attempt, true);
    if (
      prUrl !== undefined &&
      (typeof prUrl !== 'string' || prUrl.length > 300 || !/^https:\/\/\S+$/.test(prUrl))
    )
      throw invalid('bad_pr_url', 'prUrl은 300자 이하의 https:// 주소예요.');
    this.close(
      r,
      'done',
      {
        summary: text(summary, 'summary', 4000),
        pr_url: (prUrl as string | undefined) ?? null,
        sha: commitSha(sha, r.sha),
      },
      'done',
    );
    this.assignQueued();
    return { ok: true };
  }

  /** 실패. 받기 전에도 보낼 수 있다(저장소를 받지 못함 등). 맡긴 봇의 대화에 이유를 남긴다. */
  fail(auth: WorkerAuth, id: number, raw: unknown): { ok: true } {
    const { attempt, reason, sha } = input(raw);
    const r = this.mine(auth, id, attempt);
    this.close(r, 'failed', { error: text(reason, 'reason', 1000), sha: commitSha(sha, r.sha) }, 'failed');
    this.assignQueued();
    return { ok: true };
  }

  /** 작업자 스트림이 열렸다(hello 뒤). 이 작업자가 맡은 작업을 다시 보내고, 대기 작업을 배정한다. */
  ready(auth: WorkerAuth): void {
    for (const r of this.select(`worker_id = ? AND ${ACTIVE}`, auth.id))
      this.d.workers.send(auth.id, 'job', this.offerOf(r));
    this.assignQueued();
  }

  /**
   * 꺼진 작업자와 받기 시간 초과를 정리하고 대기 작업을 배정한다.
   * - running인데 작업자가 꺼짐(또는 지워짐): 이어받기 +1, 상한을 넘으면 failed.
   * - 받기를 기다리는데 작업자가 꺼짐: 세지 않고 다시 대기.
   * - 받기를 기다리는데 ACCEPT_MS가 지남: no_accept로 다시 대기하고, 그 작업자는 이번 배정에서 뺀다.
   */
  sweep(): void {
    const now = this.d.now();
    const avoid = new Map<number, number>();
    for (const r of this.select(ACTIVE)) {
      const w = r.workerId;
      if (r.status === 'running' && (w === null || !this.d.workers.online(w))) this.takeover(r);
      else if (r.status === 'running' || w === null) continue;
      else if (!this.d.workers.online(w)) this.requeue(r, 'offline');
      else if (now - (r.offeredAt ?? now) >= ACCEPT_MS) {
        avoid.set(r.id, w);
        this.requeue(r, 'no_accept');
      }
    }
    this.assignQueued(avoid);
  }

  /** SWEEP_MS마다 sweep을 돈다. 서버를 멈출 때 stop. */
  start(intervalMs = SWEEP_MS): void {
    this.stop();
    this.timer = setInterval(() => {
      try {
        this.sweep();
      } catch (e) {
        console.error('작업 확인 실패:', e);
      }
    }, intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** 작업자 없이 기다리는 작업을 오래된 것부터 배정한다. avoid는 이번에 그 작업을 주지 않을 작업자다. */
  private assignQueued(avoid = new Map<number, number>()): void {
    for (const r of this.select("status = 'queued' AND worker_id IS NULL")) {
      const w = this.pick(r.projectId, avoid.get(r.id));
      if (w !== undefined) this.offer(r, w);
    }
  }

  /** 프로젝트에 붙은 작업자 중 일을 받을 수 있고(켜짐 + 스트림) 맡은 작업이 가장 적은(상한 미만) 작업자 */
  private pick(projectId: number, avoid: number | undefined): number | undefined {
    return this.projectWorkers(projectId)
      .filter((id) => id !== avoid && this.d.workers.available(id))
      .map((id) => ({ id, n: this.busy(id) }))
      .filter((c) => c.n < MAX_PER_WORKER)
      .sort((a, b) => a.n - b.n || a.id - b.id)[0]?.id;
  }

  /** 작업자가 맡은 끝나지 않은 작업 수 */
  private busy(workerId: number): number {
    const r = this.db
      .prepare(`SELECT COUNT(*) AS n FROM jobs WHERE worker_id = ? AND ${ACTIVE}`)
      .get(workerId);
    return (r as { n: number }).n;
  }

  /** 작업자에게 job 이벤트를 보내고 받기를 기다린다. 보내지 못하면 배정을 되돌린다. */
  private offer(r: Row, workerId: number): void {
    const now = this.d.now();
    const attempt = this.tx(() => {
      this.endAttempts(r.id, 'lost', now);
      this.set(r.id, { worker_id: workerId, offered_at: now });
      const add = this.db.prepare('INSERT INTO job_attempts(job_id, worker_id, offered_at) VALUES (?, ?, ?)');
      return add.run(r.id, workerId, now).lastInsertRowid;
    });
    if (this.d.workers.send(workerId, 'job', this.offerOf(r))) this.changed(r.userId, r.id);
    else
      this.tx(() => {
        this.db.prepare('DELETE FROM job_attempts WHERE id = ?').run(attempt);
        this.db.prepare('UPDATE jobs SET worker_id = NULL, offered_at = NULL WHERE id = ?').run(r.id);
      });
  }

  private offerOf(r: Row): JobOffer {
    const p = this.db
      .prepare('SELECT name, repo, rules FROM projects WHERE id = ?')
      .get(r.projectId) as JobProject;
    const { id, branch, title, instruction } = r;
    const repo = { name: p.name, url: p.repo, rules: p.rules };
    return {
      id,
      repo,
      branch,
      title,
      instruction,
      resume: r.acceptedAt !== null,
      attempt: this.attemptCount(id),
    };
  }

  private attemptCount(id: number, workerId: number | null = null): number {
    const count = this.db
      .prepare('SELECT COUNT(*) AS n FROM job_attempts WHERE job_id = ? AND (? IS NULL OR worker_id = ?)')
      .get(id, workerId, workerId) as { n: number };
    return count.n;
  }

  /** 맡은 작업자가 꺼진 running 작업. 이어받기를 세고, 상한을 넘으면 실패로 끝낸다. */
  private takeover(r: Row): void {
    const takeovers = r.takeovers + 1;
    this.set(r.id, { takeovers });
    if (takeovers <= MAX_TAKEOVERS) this.requeue(r, 'offline');
    else {
      const error = `맡은 컴퓨터가 ${takeovers}번 꺼져서 멈췄어요(이어받기 상한 ${MAX_TAKEOVERS}번).`;
      this.close(r, 'failed', { error }, 'offline');
    }
  }

  /** 작업자를 떼고 다시 대기로 둔다. no_accept가 MAX_NO_ACCEPT번 쌓이면 실패로 끝낸다. */
  private requeue(r: Row, reason: 'offline' | 'no_accept'): void {
    this.endAttempts(r.id, reason, this.d.now());
    const missed = this.db
      .prepare("SELECT COUNT(*) AS n FROM job_attempts WHERE job_id = ? AND end_reason = 'no_accept'")
      .get(r.id) as { n: number };
    if (missed.n >= MAX_NO_ACCEPT) {
      const error = `컴퓨터가 작업을 받지 않았어요(${missed.n}번). 작업자 프로그램이 켜져 있고 최신인지 확인해 주세요.`;
      this.close(r, 'failed', { error }, reason);
      return;
    }
    this.set(r.id, { status: 'queued', worker_id: null, offered_at: null });
    this.changed(r.userId, r.id);
  }

  /** 작업을 끝낸다. 남은 시도를 닫고, done·failed면 맡긴 봇의 대화에 결과를 남겨 이벤트에 함께 싣는다. */
  private close(
    r: Row,
    status: 'done' | 'failed' | 'cancelled',
    f: { summary?: string; pr_url?: string | null; error?: string; sha?: string | null },
    reason: string,
  ): void {
    this.tx(() => {
      this.endAttempts(r.id, reason, this.d.now());
      this.set(r.id, { status, offered_at: null, summary: null, pr_url: null, error: null, ...f });
    });
    const job = this.get(r.userId, r.id) as Job;
    // 상태는 바로 알린다(앱의 작업 목록·상세가 봇의 답을 기다리지 않고 바뀐다).
    this.d.publish(r.userId, 'job', job);
    if (status === 'cancelled') return;
    // 결과 메시지는 맡긴 봇이 답을 끝낸 뒤에 남기고, 남기면 그 메시지를 실어 한 번 더 알린다
    // (바로 실패하면 봇의 답보다 먼저 기록되지 않게).
    let reported: Promise<Message | undefined>;
    try {
      reported = Promise.resolve(this.d.report(r.userId, job, resultText(job)));
    } catch (e) {
      reported = Promise.reject(e);
    }
    void reported
      .catch(() => undefined)
      .then((message) => {
        if (message) this.d.publish(r.userId, 'job', { ...(this.get(r.userId, r.id) ?? job), message });
      });
  }

  private endAttempts(jobId: number, reason: string, now: number): void {
    this.db
      .prepare('UPDATE job_attempts SET ended_at = ?, end_reason = ? WHERE job_id = ? AND ended_at IS NULL')
      .run(now, reason, jobId);
  }

  /**
   * 이 작업자에게 배정된 끝나지 않은 작업(running이면 받은 뒤여야 한다).
   * 남의 작업은 404, 다른 작업자에게 넘어갔거나 끝난 작업은 409(늦게 깨어난 작업자가 덮어쓰지 않게).
   */
  private mine(auth: WorkerAuth, id: number, attempt: unknown, running = false): Row {
    const [r] = this.select('user_id = ? AND id = ?', auth.userId, id);
    if (!r) throw notFound();
    // 구버전 작업자는 시도 번호를 보내지 않는다. 같은 컴퓨터가 두 번 맡으면 이전 요청과 구별할 수 없어 거절한다.
    const current =
      attempt === undefined ? this.attemptCount(id, auth.id) === 1 : attempt === this.attemptCount(id);
    if (r.workerId !== auth.id || !current || (r.status !== 'queued' && r.status !== 'running'))
      throw new AppError(
        'conflict',
        'job_moved',
        '이 컴퓨터가 맡은 작업이 아니에요(넘어갔거나 끝남). 멈춰 주세요.',
      );
    if (running && r.status !== 'running')
      throw new AppError('conflict', 'not_accepted', '먼저 accept로 작업을 받아 주세요.');
    return r;
  }

  private changed(userId: number, id: number): void {
    const job = this.get(userId, id);
    if (job) this.d.publish(userId, 'job', job);
  }

  /** 칸 이름은 코드에서만 온다(바깥 입력이 아니다). updated_at도 함께 바꾼다. */
  private set(id: number, f: Record<string, string | number | null>): void {
    const keys = Object.keys(f);
    this.db
      .prepare(`UPDATE jobs SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
      .run(...keys.map((k) => f[k] as string | number | null), this.d.now(), id);
  }

  private select(where: string, ...args: (string | number)[]): Row[] {
    return this.db.prepare(`SELECT ${COLS} FROM jobs WHERE ${where} ORDER BY id`).all(...args) as Row[];
  }

  private projectWorkers(projectId: number): number[] {
    const rows = this.db
      .prepare('SELECT worker_id FROM project_workers WHERE project_id = ? ORDER BY worker_id')
      .all(projectId) as { worker_id: number }[];
    return rows.map((w) => w.worker_id);
  }

  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
}

/** 맡긴 봇의 대화에 남길 결과 글 */
export function resultText(job: Job): string {
  const head = `작업 #${job.id} "${job.title}"`;
  if (job.status !== 'done') return `${head}이(가) 실패했어요: ${job.error}`;
  return [`${head}을(를) 끝냈어요.`, job.summary, job.prUrl && `PR: ${job.prUrl}`].filter(Boolean).join('\n');
}

const view = ({ userId: _, ...job }: Row): Job => job;

function commitSha(value: unknown, previous: string | null): string | null {
  if (value === undefined) return previous;
  if (typeof value !== 'string' || !/^[0-9a-f]{7,64}$/i.test(value))
    throw invalid('bad_sha', 'sha는 7~64자의 16진수 커밋 id예요.');
  return value;
}

function input(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw invalid('bad_body', '본문은 객체여야 해요.');
  return raw as Record<string, unknown>;
}

/** 앞뒤 공백을 뗀 1~max자(코드 포인트) 글 */
function text(v: unknown, label: string, max: number): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s || [...s].length > max) throw invalid('bad_field', `${label}은(는) 1~${max}자 글이에요.`);
  return s;
}

const invalid = (code: string, message: string) => new AppError('invalid', code, message);
const notFound = () => new AppError('not_found', 'not_found', '없는 작업이에요.');
