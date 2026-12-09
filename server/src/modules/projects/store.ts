/**
 * 프로젝트: 개발 봇이 일할 저장소. git 원격 주소, 저장소 규칙(마크다운), 이 프로젝트를 맡을 수 있는 컴퓨터(작업자)를 둔다.
 */
import { AppError } from '../../core/errors.ts';
import type { Db } from '../../infra/db.ts';

/** 한 회원이 둘 수 있는 프로젝트 수 */
export const MAX_PROJECTS = 30;
export const MAX_PROJECT_NAME = 40;
export const MAX_REPO = 300;
export const MAX_RULES = 4000;
/** git 원격 주소로 받는 형태: https://, git@, ssh:// 로 시작하고 공백이 없다. */
const REPO = /^(https:\/\/|git@|ssh:\/\/)\S+$/;

export type Project = {
  id: number;
  name: string;
  /** git 원격 주소 */
  repo: string;
  /** 저장소 규칙(마크다운) */
  rules: string;
  /** 이 프로젝트를 맡을 수 있는 작업자 id */
  workerIds: number[];
  createdAt: number;
  updatedAt: number;
};

type Fields = { name: string; repo: string; rules: string };
type Input = { name?: unknown; repo?: unknown; rules?: unknown; workerIds?: unknown };
type Row = { id: number; name: string; repo: string; rules: string; created_at: number; updated_at: number };

/** 한 회원의 프로젝트. 남의 프로젝트는 없는 프로젝트처럼, 남의 작업자는 없는 작업자처럼 다룬다. */
export class ProjectStore {
  private readonly db: Db;
  private readonly userId: number;

  constructor(db: Db, userId: number) {
    this.db = db;
    this.userId = userId;
  }

  list(): Project[] {
    const rows = this.db
      .prepare('SELECT * FROM projects WHERE user_id = ? ORDER BY name COLLATE NOCASE, id')
      .all(this.userId) as Row[];
    return rows.map((r) => this.toProject(r));
  }

  get(id: number): Project | undefined {
    const r = this.db.prepare('SELECT * FROM projects WHERE user_id = ? AND id = ?').get(this.userId, id) as
      | Row
      | undefined;
    return r && this.toProject(r);
  }

  /** 새 프로젝트 {name, repo, rules?, workerIds?} */
  create(raw: unknown, now = Date.now()): Project {
    const o = input(raw);
    const f = checkFields(o);
    const workerIds = o.workerIds === undefined ? [] : this.checkWorkers(o.workerIds);
    this.checkName(f.name);
    const n = this.db.prepare('SELECT COUNT(*) AS n FROM projects WHERE user_id = ?').get(this.userId) as {
      n: number;
    };
    if (n.n >= MAX_PROJECTS)
      throw new AppError('conflict', 'project_limit', `프로젝트는 ${MAX_PROJECTS}개까지 둘 수 있어요.`);
    return this.transaction(() => {
      const r = this.db
        .prepare(
          'INSERT INTO projects(user_id, name, repo, rules, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(this.userId, f.name, f.repo, f.rules, now, now);
      const id = Number(r.lastInsertRowid);
      this.setWorkers(id, workerIds);
      return this.get(id) as Project;
    });
  }

  /** 준 칸만 고친다. workerIds를 주면 맡을 컴퓨터를 그 목록으로 바꾼다. */
  update(id: number, raw: unknown, now = Date.now()): Project {
    const cur = this.get(id);
    if (!cur) throw notFound();
    const o = input(raw);
    const f = checkFields({
      name: o.name ?? cur.name,
      repo: o.repo ?? cur.repo,
      rules: o.rules ?? cur.rules,
    });
    const workerIds = o.workerIds === undefined ? undefined : this.checkWorkers(o.workerIds);
    this.checkName(f.name, id);
    // 맡긴 작업은 승인한 저장소에서 일해야 한다. 끝나지 않은 작업이 있으면 주소를 바꾸지 않는다.
    if (f.repo !== cur.repo) {
      const active = this.db
        .prepare("SELECT 1 FROM jobs WHERE project_id = ? AND status IN ('queued', 'running') LIMIT 1")
        .get(id);
      if (active)
        throw new AppError(
          'conflict',
          'project_busy',
          '끝나지 않은 작업이 있어 저장소 주소를 바꿀 수 없어요. 작업을 멈추거나 끝난 뒤에 바꿔 주세요.',
        );
    }
    return this.transaction(() => {
      this.db
        .prepare(
          'UPDATE projects SET name = ?, repo = ?, rules = ?, updated_at = ? WHERE user_id = ? AND id = ?',
        )
        .run(f.name, f.repo, f.rules, now, this.userId, id);
      if (workerIds) this.setWorkers(id, workerIds);
      return this.get(id) as Project;
    });
  }

  /** 프로젝트를 지운다. 붙인 작업자 기록도 함께 지워진다(외래 키 CASCADE). */
  remove(id: number): boolean {
    return (
      this.db.prepare('DELETE FROM projects WHERE user_id = ? AND id = ?').run(this.userId, id).changes > 0
    );
  }

  private checkName(name: string, selfId = -1): void {
    const taken = this.db
      .prepare('SELECT 1 FROM projects WHERE user_id = ? AND name = ? COLLATE NOCASE AND id != ?')
      .get(this.userId, name, selfId);
    if (taken) throw new AppError('conflict', 'name_taken', `같은 이름의 프로젝트가 있어요: ${name}`);
  }

  /** workerIds는 이 회원의 작업자 id 목록이어야 한다. */
  private checkWorkers(raw: unknown): number[] {
    if (!Array.isArray(raw) || raw.some((id) => !Number.isSafeInteger(id)))
      throw new AppError('invalid', 'bad_workers', 'workerIds는 컴퓨터 id 목록이어야 해요.');
    const ids = [...new Set(raw as number[])];
    const mine = this.db.prepare('SELECT 1 FROM workers WHERE user_id = ? AND id = ?');
    for (const id of ids)
      if (!mine.get(this.userId, id))
        throw new AppError('invalid', 'unknown_worker', `없는 컴퓨터예요: ${id}`);
    return ids;
  }

  private setWorkers(projectId: number, workerIds: number[]): void {
    this.db.prepare('DELETE FROM project_workers WHERE project_id = ?').run(projectId);
    const add = this.db.prepare('INSERT INTO project_workers(project_id, worker_id) VALUES (?, ?)');
    for (const id of workerIds) add.run(projectId, id);
  }

  private toProject(r: Row): Project {
    const workers = this.db
      .prepare('SELECT worker_id FROM project_workers WHERE project_id = ? ORDER BY worker_id')
      .all(r.id) as { worker_id: number }[];
    return {
      id: r.id,
      name: r.name,
      repo: r.repo,
      rules: r.rules,
      workerIds: workers.map((w) => w.worker_id),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  private transaction<T>(fn: () => T): T {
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

function input(raw: unknown): Input {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new AppError('invalid', 'bad_body', '프로젝트 정보는 객체여야 해요.');
  return raw as Input;
}

/** 이름·저장소 주소·규칙 검사. 앞뒤 공백을 떼고 글자 수(코드 포인트)로 센다. 규칙은 비워도 된다. */
function checkFields(o: Input): Fields {
  const name = typeof o.name === 'string' ? o.name.trim() : '';
  if (!name || [...name].length > MAX_PROJECT_NAME)
    throw new AppError('invalid', 'bad_name', `프로젝트 이름은 1~${MAX_PROJECT_NAME}자로 정해 주세요.`);
  const repo = typeof o.repo === 'string' ? o.repo.trim() : '';
  if (repo.length > MAX_REPO || !REPO.test(repo))
    throw new AppError(
      'invalid',
      'bad_repo',
      `저장소 주소는 https://, git@, ssh:// 로 시작하는 ${MAX_REPO}자 이하의 git 원격 주소여야 해요.`,
    );
  if (o.rules !== undefined && typeof o.rules !== 'string')
    throw new AppError('invalid', 'bad_rules', '저장소 규칙은 글이어야 해요.');
  const rules = (o.rules ?? '').trim();
  if ([...rules].length > MAX_RULES)
    throw new AppError('invalid', 'bad_rules', `저장소 규칙은 ${MAX_RULES}자까지 적을 수 있어요.`);
  return { name, repo, rules };
}

const notFound = () => new AppError('not_found', 'not_found', '없는 프로젝트예요.');
