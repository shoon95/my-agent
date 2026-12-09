/**
 * 스킬: 사용자가 승인해 저장한 일하는 방법(마크다운 본문). 봇마다 켜서 쓴다.
 *
 * 회원 작업 폴더의 .claude/skills/<이름>/SKILL.md가 아니라 SQLite에 둔다. SDK가 그 폴더를 읽게 하려면
 * settingSources에 project를 켜야 하는데, 그러면 봇이 파일 쓰기로 .claude/settings.json(훅·권한)을 만들어
 * 자기 권한을 바꿀 수 있고, 봇별로 켜고 끄기도 어렵다. 그래서 runner의 settingSources는 비워 두고
 * 스킬은 서버 안 도구(skill_list·skill_read·skill_save)로만 읽고 쓴다.
 */
import { AppError } from '../../core/errors.ts';
import type { Db } from '../../infra/db.ts';

/** 한 회원이 둘 수 있는 스킬 수 */
export const MAX_SKILLS = 50;
/** 한 봇에 켤 수 있는 스킬 수 */
export const MAX_BOT_SKILLS = 20;
export const MAX_NAME = 40;
export const MAX_DESCRIPTION = 200;
export const MAX_BODY = 8000;

/** 목록에 보이는 스킬. botIds는 이 스킬을 켠 봇들이다. */
export type SkillSummary = {
  id: number;
  name: string;
  /** 언제 쓰는 방법인지 */
  description: string;
  botIds: string[];
  updatedAt: number;
};

export type Skill = SkillSummary & { body: string; createdAt: number };

/** 저장할 내용(이름·설명·본문) */
export type SkillFields = { name: string; description: string; body: string };

type Row = {
  id: number;
  name: string;
  description: string;
  body: string;
  created_at: number;
  updated_at: number;
};

/** 한 회원의 스킬과 봇별로 켠 스킬을 읽고 쓴다. 남의 스킬은 없는 스킬처럼 다룬다. */
export class SkillStore {
  private readonly db: Db;
  private readonly userId: number;
  private readonly hasBot: (id: string) => boolean;

  constructor(db: Db, userId: number, hasBot: (id: string) => boolean) {
    this.db = db;
    this.userId = userId;
    this.hasBot = hasBot;
  }

  list(): SkillSummary[] {
    const rows = this.db
      .prepare('SELECT * FROM skills WHERE user_id = ? ORDER BY name COLLATE NOCASE, id')
      .all(this.userId) as Row[];
    return rows.map((r) => {
      const { body: _b, createdAt: _c, ...summary } = this.toSkill(r);
      return summary;
    });
  }

  get(id: number): Skill | undefined {
    const r = this.db.prepare('SELECT * FROM skills WHERE user_id = ? AND id = ?').get(this.userId, id) as
      | Row
      | undefined;
    return r && this.toSkill(r);
  }

  /** 이름으로 찾는다(대소문자 무시). */
  byName(name: string): Skill | undefined {
    const r = this.db
      .prepare('SELECT * FROM skills WHERE user_id = ? AND name = ? COLLATE NOCASE')
      .get(this.userId, name.trim()) as Row | undefined;
    return r && this.toSkill(r);
  }

  /** 새 스킬 {name, description, body, botIds?} */
  create(raw: unknown, now = Date.now()): Skill {
    const o = input(raw);
    const fields = checkFields(o);
    const botIds = o.botIds === undefined ? [] : this.checkBots(o.botIds);
    this.checkNew(fields.name);
    return this.transaction(() => {
      const id = this.insert(fields, now);
      this.setBots(id, botIds);
      return this.get(id) as Skill;
    });
  }

  /** 준 칸만 고친다. botIds를 주면 켠 봇을 그 목록으로 바꾼다. */
  update(id: number, raw: unknown, now = Date.now()): Skill {
    const cur = this.get(id);
    if (!cur) throw notFound();
    const o = input(raw);
    const fields = checkFields({
      name: o.name ?? cur.name,
      description: o.description ?? cur.description,
      body: o.body ?? cur.body,
    });
    const taken = this.byName(fields.name);
    if (taken && taken.id !== id) throw nameTaken(fields.name);
    const botIds = o.botIds === undefined ? undefined : this.checkBots(o.botIds, id);
    return this.transaction(() => {
      this.rewrite(id, fields, now);
      if (botIds) this.setBots(id, botIds);
      return this.get(id) as Skill;
    });
  }

  /** 스킬을 지운다. 봇에 켠 기록도 함께 지워진다(외래 키 CASCADE). */
  remove(id: number): boolean {
    const r = this.db.prepare('DELETE FROM skills WHERE user_id = ? AND id = ?').run(this.userId, id);
    return r.changes > 0;
  }

  /**
   * 봇이 저장하는 스킬(skill_save). 같은 이름이 있으면 그 스킬을 고치고, 없으면 새로 만든다. 저장하면 그 봇에게 켠다.
   * 승인을 묻기 전에 checkSave로 같은 검사를 먼저 해서, 승인한 뒤에 실패하지 않게 한다.
   */
  save(botId: string, fields: SkillFields, now = Date.now()): { skill: Skill; created: boolean } {
    const f = this.checkSave(botId, fields);
    const cur = this.byName(f.name);
    return this.transaction(() => {
      let id = cur?.id;
      if (id === undefined) id = this.insert(f, now);
      else this.rewrite(id, f, now);
      this.db
        .prepare('INSERT OR IGNORE INTO bot_skills(user_id, bot_id, skill_id) VALUES (?, ?, ?)')
        .run(this.userId, botId, id);
      return { skill: this.get(id) as Skill, created: cur === undefined };
    });
  }

  /**
   * save가 할 검사(길이, 개수 상한, 봇에 켤 수 있는지). 맞으면 다듬은 내용을 돌려준다.
   * 같은 이름의 스킬이 있으면 이 봇에게 켜진 것만 고칠 수 있다(다른 봇이 쓰는 방법을 대화로 바꾸지 않게).
   */
  checkSave(botId: string, fields: SkillFields): SkillFields {
    const f = checkFields(fields);
    if (!this.hasBot(botId)) throw unknownBot(botId);
    const cur = this.byName(f.name);
    if (cur && !cur.botIds.includes(botId))
      throw new AppError(
        'invalid',
        'skill_not_on_bot',
        `'${cur.name}' 스킬은 이 봇에게 켜져 있지 않아 고칠 수 없어요. 다른 이름으로 저장하거나 앱에서 고쳐 주세요.`,
      );
    if (!cur) this.checkNew(f.name);
    this.checkBotRoom(botId, cur?.id);
    return f;
  }

  /** 이 봇에게 켠 스킬(이름 순, MAX_BOT_SKILLS개까지) */
  forBot(botId: string): Skill[] {
    const rows = this.db
      .prepare(
        `SELECT s.* FROM skills s JOIN bot_skills b ON b.skill_id = s.id AND b.user_id = s.user_id
         WHERE s.user_id = ? AND b.bot_id = ? ORDER BY s.name COLLATE NOCASE, s.id LIMIT ?`,
      )
      .all(this.userId, botId, MAX_BOT_SKILLS) as Row[];
    return rows.map((r) => this.toSkill(r));
  }

  private insert(f: SkillFields, now: number): number {
    const r = this.db
      .prepare(
        'INSERT INTO skills(user_id, name, description, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(this.userId, f.name, f.description, f.body, now, now);
    return Number(r.lastInsertRowid);
  }

  private rewrite(id: number, f: SkillFields, now: number): void {
    this.db
      .prepare(
        'UPDATE skills SET name = ?, description = ?, body = ?, updated_at = ? WHERE user_id = ? AND id = ?',
      )
      .run(f.name, f.description, f.body, now, this.userId, id);
  }

  /** 새 이름으로 만들 수 있는지(같은 이름 없음, 개수 상한 안) */
  private checkNew(name: string): void {
    if (this.byName(name)) throw nameTaken(name);
    const n = this.db.prepare('SELECT COUNT(*) AS n FROM skills WHERE user_id = ?').get(this.userId) as {
      n: number;
    };
    if (n.n >= MAX_SKILLS)
      throw new AppError('conflict', 'skill_limit', `스킬은 ${MAX_SKILLS}개까지 둘 수 있어요.`);
  }

  /** botIds 검사: 이 회원의 봇 id 목록이고, 봇마다 켠 스킬이 상한을 넘지 않아야 한다. */
  private checkBots(raw: unknown, skillId?: number): string[] {
    if (!Array.isArray(raw) || raw.some((id) => typeof id !== 'string'))
      throw new AppError('invalid', 'bad_bots', 'botIds는 봇 id 목록이어야 해요.');
    const ids = [...new Set(raw as string[])];
    for (const id of ids) {
      if (!this.hasBot(id)) throw unknownBot(id);
      this.checkBotRoom(id, skillId);
    }
    return ids;
  }

  /** 이 봇에 스킬을 하나 더 켤 수 있는지. 이미 켠 스킬(skillId)이면 늘지 않는다. */
  private checkBotRoom(botId: string, skillId?: number): void {
    const n = this.db
      .prepare('SELECT COUNT(*) AS n FROM bot_skills WHERE user_id = ? AND bot_id = ? AND skill_id != ?')
      .get(this.userId, botId, skillId ?? -1) as { n: number };
    if (n.n >= MAX_BOT_SKILLS)
      throw new AppError(
        'conflict',
        'bot_skill_limit',
        `봇 하나에는 스킬을 ${MAX_BOT_SKILLS}개까지 켤 수 있어요(${botId}).`,
      );
  }

  private setBots(skillId: number, botIds: string[]): void {
    this.db.prepare('DELETE FROM bot_skills WHERE user_id = ? AND skill_id = ?').run(this.userId, skillId);
    const add = this.db.prepare('INSERT INTO bot_skills(user_id, bot_id, skill_id) VALUES (?, ?, ?)');
    for (const id of botIds) add.run(this.userId, id, skillId);
  }

  private toSkill(r: Row): Skill {
    const bots = this.db
      .prepare('SELECT bot_id FROM bot_skills WHERE user_id = ? AND skill_id = ? ORDER BY bot_id')
      .all(this.userId, r.id) as { bot_id: string }[];
    return {
      id: r.id,
      name: r.name,
      description: r.description,
      body: r.body,
      botIds: bots.map((b) => b.bot_id),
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

type Input = { name?: unknown; description?: unknown; body?: unknown; botIds?: unknown };

function input(raw: unknown): Input {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new AppError('invalid', 'bad_body', '스킬 정보는 객체여야 해요.');
  return raw as Input;
}

/** 이름·설명·본문 검사. 앞뒤 공백을 떼고 글자 수(코드 포인트)로 센다. */
function checkFields(o: Input): SkillFields {
  return {
    name: text(o.name, 'bad_name', `스킬 이름은 1~${MAX_NAME}자로 정해 주세요.`, MAX_NAME),
    description: text(
      o.description,
      'bad_description',
      `설명(언제 쓰는 방법인지)은 1~${MAX_DESCRIPTION}자로 적어 주세요.`,
      MAX_DESCRIPTION,
    ),
    body: text(o.body, 'bad_body_text', `본문은 1~${MAX_BODY}자로 적어 주세요.`, MAX_BODY),
  };
}

function text(v: unknown, code: string, message: string, max: number): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s || [...s].length > max) throw new AppError('invalid', code, message);
  return s;
}

const notFound = () => new AppError('not_found', 'not_found', '없는 스킬이에요.');
const nameTaken = (name: string) =>
  new AppError('conflict', 'name_taken', `같은 이름의 스킬이 있어요: ${name}`);
const unknownBot = (id: string) => new AppError('invalid', 'unknown_bot', `없는 봇이에요: ${id}`);
