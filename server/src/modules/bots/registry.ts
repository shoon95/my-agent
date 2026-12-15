import type { AgentDefinitionLite } from '../../adapters/claude/runner.ts';
import { AppError } from '../../core/errors.ts';
import type { Db } from '../../infra/db.ts';
import {
  ASK_TOOLS,
  BROWSER_TOOLS,
  belowFloor,
  defaultGrants,
  GITHUB_TOOLS,
  JOB_TOOLS,
  LEVELS,
  MODEL_OPTIONS,
  type ModelOption,
  ROUTINE_TOOLS,
  SKILL_RULE,
  SKILL_TOOLS,
  TOOL_RESULT_RULE,
  TOOL_RULES,
  TOOL_TEXT,
  type ToolGrant,
  type ToolLevel,
  type ToolRule,
} from './permissions.ts';

export type Bot = {
  id: string;
  name: string;
  /** 짧은 역할 이름(예: 리서처) */
  title: string;
  /** 무슨 일을 맡는지. 비서가 일을 맡길 봇을 고를 때 이 설명을 본다. */
  description: string;
  systemPrompt: string;
  /** 쓸 수 있는 도구와 단계(always·review·ask·block) */
  tools: ToolGrant[];
  model: string;
  builtin: boolean;
  createdAt: number;
  updatedAt: number;
};

export type BotInput = Partial<
  Pick<Bot, 'name' | 'title' | 'description' | 'systemPrompt' | 'tools' | 'model'>
>;

/**
 * 지금 봇에게 줄 수 있는 도구. 파일 도구는 서버 작업 폴더 안에서만 쓴다. 명령 실행(Bash)은 승인 기능(#7) 뒤에 연다.
 * 루틴·스킬 도구는 적지 않아도 기본 단계로 열리고, 적으면 그 봇에서만 더 엄하게(block 포함) 바꾼다.
 * 작업 도구는 개발자 봇에게만 적지 않아도 열리고, 다른 봇은 설정에 적어야 열린다.
 * GitHub 도구는 적은 봇만 쓴다(PR 정리 봇 템플릿이 적는다).
 * 브라우저 도구도 적지 않아도 기본 단계로 열린다(사용자 결정: 모든 봇이 기본으로 쓴다). 끄려면 block으로 적는다.
 */
export const AVAILABLE_TOOLS: readonly string[] = [
  ...['WebSearch', 'WebFetch', 'Read', 'Glob', 'Grep', 'Write', 'Edit'],
  ...Object.values(ROUTINE_TOOLS),
  ...Object.values(BROWSER_TOOLS),
  ...Object.values(SKILL_TOOLS),
  ...Object.values(JOB_TOOLS),
  ...Object.values(GITHUB_TOOLS),
  ...Object.values(ASK_TOOLS),
];
/** 봇 편집 화면이 고를 수 있는 도구 하나: 이름, 보여 줄 말, 기본 단계, 가장 느슨하게 둘 수 있는 단계 */
export type ToolOption = {
  name: string;
  label: string;
  summary: string;
  default: ToolLevel;
  floor: ToolLevel;
  /** 봇 설정에서 생략해도 열리는 대상. 없으면 명시한 봇만 쓴다. */
  defaultFor?: 'all' | string[];
};

/** 봇 편집 화면에 줄 도구·모델 선택지. 도구는 AVAILABLE_TOOLS 순서다. */
export function botOptions(): { tools: ToolOption[]; models: ModelOption[] } {
  const common = new Set<string>([
    ...Object.values(ROUTINE_TOOLS),
    ...Object.values(BROWSER_TOOLS),
    ...Object.values(SKILL_TOOLS),
    ...Object.values(ASK_TOOLS),
  ]);
  const jobs = new Set<string>(Object.values(JOB_TOOLS));
  const tools = AVAILABLE_TOOLS.map((name): ToolOption => {
    const text = TOOL_TEXT[name] ?? { label: name, summary: '' };
    const rule = TOOL_RULES[name] ?? { default: 'ask', floor: 'ask' };
    const option: ToolOption = { name, ...text, ...rule };
    if (common.has(name)) option.defaultFor = 'all';
    else if (jobs.has(name)) option.defaultFor = [DEVELOPER_ID];
    return option;
  });
  return { tools, models: [...MODEL_OPTIONS] };
}

/** 위임 도구. 이름이 바뀐 적이 있어 둘 다 받는다. */
export const DELEGATE_TOOLS = ['Agent', 'Task'] as const;

export const ASSISTANT_ID = 'assistant';
/** 기본 개발자 봇. 작업 도구(JOB_TOOLS)를 기본으로 받는다. */
export const DEVELOPER_ID = 'developer';

const DEFAULT_BOTS: Omit<Bot, 'createdAt' | 'updatedAt' | 'builtin'>[] = [
  {
    id: ASSISTANT_ID,
    name: '비서',
    title: '총괄',
    description: '사용자와 대화하고, 일을 알맞은 봇에게 나눠 맡기고 결과를 정리해 보고한다.',
    systemPrompt:
      '너는 사용자의 개인 비서이자 봇 팀의 총괄이다. 간단한 질문은 직접 답한다. 조사·코드처럼 시간이 드는 일은 설명이 맞는 봇에게 맡기고, 결과를 짧게 정리해 보고한다.',
    tools: defaultGrants(['WebSearch', 'WebFetch']),
    model: 'sonnet',
  },
  {
    id: 'researcher',
    name: '리서처',
    title: '조사',
    description: '웹에서 자료를 찾아 읽고, 출처와 함께 핵심만 정리한다. 비교·조사·최신 정보 확인을 맡는다.',
    systemPrompt:
      '너는 조사 담당이다. 웹 검색으로 자료를 찾고 직접 읽어 확인한 내용만 쓴다. 결론을 먼저, 근거와 출처 링크를 뒤에 붙인다.',
    tools: defaultGrants(['WebSearch', 'WebFetch']),
    model: 'sonnet',
  },
  {
    id: DEVELOPER_ID,
    name: '개발자',
    title: '개발',
    description: '코드를 읽고 쓰고 고친다. 작은 스크립트, 코드 설명, 파일 작업을 맡는다.',
    systemPrompt:
      '너는 개발 담당이다. 작업 폴더 안에서 코드를 읽고 고친다. 바꾼 것과 확인한 방법을 짧게 보고한다.',
    tools: defaultGrants(['Read', 'Glob', 'Grep', 'Write', 'Edit', 'WebFetch']),
    model: 'opus',
  },
];

type Row = {
  id: string;
  name: string;
  title: string;
  description: string;
  system_prompt: string;
  tools: string;
  model: string;
  builtin: number;
  created_at: number;
  updated_at: number;
};

/** AVAILABLE_TOOLS 밖에서 봇 설정에 적을 수 있는 도구(연결 도구 mcp__c<id>__<도구>)의 단계. 모르는 이름이면 undefined. */
export type ExtraToolRule = (name: string) => ToolRule | undefined;

/** 한 사람의 봇 정의를 DB에 두고 읽고 쓴다. 처음 쓸 때 기본 봇(비서·리서처·개발자)이 없으면 만든다. */
export class BotRegistry {
  private readonly db: Db;
  private readonly userId: number;
  private readonly extraRule: ExtraToolRule;

  constructor(
    db: Db,
    userId: number,
    opts: { mainModel?: string; extraRule?: ExtraToolRule } = {},
    now = Date.now(),
  ) {
    this.db = db;
    this.userId = userId;
    this.extraRule = opts.extraRule ?? (() => undefined);
    for (const b of DEFAULT_BOTS) {
      const model = b.id === ASSISTANT_ID && opts.mainModel ? opts.mainModel : b.model;
      this.db
        .prepare(
          `INSERT OR IGNORE INTO bots(user_id, id, name, title, description, system_prompt, tools, model, builtin, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          userId,
          b.id,
          b.name,
          b.title,
          b.description,
          b.systemPrompt,
          JSON.stringify(b.tools),
          model,
          now,
          now,
        );
    }
  }

  list(): Bot[] {
    return (
      this.db
        .prepare('SELECT * FROM bots WHERE user_id = ? ORDER BY builtin DESC, created_at, rowid')
        .all(this.userId) as Row[]
    ).map(toBot);
  }

  get(id: string): Bot | undefined {
    const r = this.db.prepare('SELECT * FROM bots WHERE user_id = ? AND id = ?').get(this.userId, id) as
      | Row
      | undefined;
    return r && toBot(r);
  }

  create(raw: BotInput & { id?: string }, now = Date.now()): Bot {
    const input = checkInput(raw);
    const name = req(input.name, 'name');
    const id = input.id ?? slug(name, now);
    if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(id))
      throw new AppError('invalid', 'bad_id', 'id는 영문 소문자·숫자·-로 2~40자예요.');
    if (this.get(id)) throw new AppError('conflict', 'exists', '같은 id의 봇이 있어요.');
    const bot = {
      name,
      title: req(input.title, 'title'),
      description: req(input.description, 'description'),
      systemPrompt: input.systemPrompt?.trim() || `너는 ${name}이다. ${input.description}`,
      tools:
        input.tools !== undefined
          ? checkGrants(input.tools, this.extraRule)
          : defaultGrants(['WebSearch', 'WebFetch']),
      model: input.model?.trim() || 'sonnet',
    };
    this.db
      .prepare(
        `INSERT INTO bots(user_id, id, name, title, description, system_prompt, tools, model, builtin, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      )
      .run(
        this.userId,
        id,
        bot.name,
        bot.title,
        bot.description,
        bot.systemPrompt,
        JSON.stringify(bot.tools),
        bot.model,
        now,
        now,
      );
    return this.get(id) as Bot;
  }

  update(id: string, raw: BotInput, now = Date.now()): Bot {
    const input = checkInput(raw);
    const cur = this.get(id);
    if (!cur) throw new AppError('not_found', 'not_found', '없는 봇이에요.');
    const next = {
      name: input.name?.trim() || cur.name,
      title: input.title?.trim() || cur.title,
      description: input.description?.trim() || cur.description,
      systemPrompt: input.systemPrompt?.trim() || cur.systemPrompt,
      tools: input.tools !== undefined ? checkGrants(input.tools, this.extraRule) : cur.tools,
      model: input.model?.trim() || cur.model,
    };
    this.db
      .prepare(
        `UPDATE bots SET name = ?, title = ?, description = ?, system_prompt = ?, tools = ?, model = ?, updated_at = ?
         WHERE user_id = ? AND id = ?`,
      )
      .run(
        next.name,
        next.title,
        next.description,
        next.systemPrompt,
        JSON.stringify(next.tools),
        next.model,
        now,
        this.userId,
        id,
      );
    return this.get(id) as Bot;
  }

  /**
   * 봇을 복제한다. 역할·설명·프롬프트·도구·모델을 그대로 가져오고 builtin은 false다.
   * 이름은 name(앞뒤 공백 뺌)이 비면 "<원래 이름> 사본". id는 이름으로 만들고 겹치면 -2, -3…을 붙인다.
   * 대화·실행 기록·기억은 가져오지 않는다. 나중에 봇별 연결·비밀값이 생겨도 복제 대상이 아니다(새로 연결한다).
   */
  clone(id: string, name: unknown, now = Date.now()): Bot {
    const src = this.get(id);
    if (!src) throw new AppError('not_found', 'not_found', '없는 봇이에요.');
    if (name !== undefined && typeof name !== 'string')
      throw new AppError('invalid', 'bad_field', 'name는 문자열이어야 해요.');
    const botName = (typeof name === 'string' && name.trim()) || `${src.name} 사본`;
    const { title, description, systemPrompt, tools, model } = src;
    const input = { name: botName, title, description, systemPrompt, tools, model };
    return this.create({ ...input, id: this.freeId(slug(botName, now)) }, now);
  }

  /** base가 비어 있으면 그대로, 겹치면 -2, -3…을 붙인 첫 빈 id(40자를 넘지 않게 base를 줄인다) */
  private freeId(base: string): string {
    for (let i = 1; ; i++) {
      const tail = i === 1 ? '' : `-${i}`;
      const id = `${base.slice(0, 40 - tail.length).replace(/-$/, '')}${tail}`;
      if (!this.get(id)) return id;
    }
  }

  /** botId가 일을 맡길 수 있는 다른 봇들(SDK 서브에이전트 정의). 비서만 위임한다. */
  delegates(botId: string): Record<string, AgentDefinitionLite> {
    if (botId !== ASSISTANT_ID) return {};
    const out: Record<string, AgentDefinitionLite> = {};
    for (const b of this.list()) {
      if (b.id === botId) continue;
      out[b.id] = {
        description: `${b.title}: ${b.description}`,
        prompt: `${b.systemPrompt}\n${TOOL_RESULT_RULE}\n${SKILL_RULE}`,
        grants: b.tools,
        model: b.model,
      };
    }
    return out;
  }
}

function toBot(r: Row): Bot {
  return {
    id: r.id,
    name: r.name,
    title: r.title,
    description: r.description,
    systemPrompt: r.system_prompt,
    tools: JSON.parse(r.tools) as ToolGrant[],
    model: r.model,
    builtin: r.builtin === 1,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function req(v: unknown, field: string): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) throw new AppError('invalid', 'missing', `${field}가 필요해요.`);
  return s;
}

/**
 * tools 검사: {name, level} 목록이어야 하고, 도구는 AVAILABLE_TOOLS 안이거나 extra가 아는 도구(연결 도구),
 * 단계는 도구의 floor 이상. 같은 도구는 뒤의 단계를 쓴다.
 * 지운 연결이나 다시 받은 목록에서 빠진 연결 도구(mcp__c<id>__…)는 오류 없이 뺀다(앱이 받은 목록을 그대로 돌려보내도 되게).
 */
function checkGrants(tools: unknown, extra: ExtraToolRule): ToolGrant[] {
  if (!Array.isArray(tools)) throw new AppError('invalid', 'bad_tools', 'tools는 목록이어야 해요.');
  const out = new Map<string, ToolLevel>();
  for (const t of tools as unknown[]) {
    const { name, level } = (t && typeof t === 'object' ? t : {}) as { name?: unknown; level?: unknown };
    if (typeof name !== 'string' || !(LEVELS as readonly unknown[]).includes(level))
      throw new AppError(
        'invalid',
        'bad_tools',
        'tools는 {name, level} 목록이에요(level: always, review, ask, block).',
      );
    const rule = AVAILABLE_TOOLS.includes(name) ? (TOOL_RULES[name] ?? { floor: 'ask' }) : extra(name);
    if (!rule && /^mcp__c\d+__/.test(name)) continue;
    if (!rule) throw new AppError('invalid', 'bad_tools', `쓸 수 없는 도구예요: ${name}`);
    if (belowFloor(name, level as ToolLevel, rule.floor))
      throw new AppError('invalid', 'below_floor', `${name} 도구는 ${rule.floor}보다 느슨하게 둘 수 없어요.`);
    out.set(name, level as ToolLevel);
  }
  return [...out].map(([name, level]) => ({ name, level }));
}

function slug(name: string, now: number): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return base.length >= 2 ? base.slice(0, 30) : `bot-${now.toString(36)}`;
}

const STRING_FIELDS = ['id', 'name', 'title', 'description', 'systemPrompt', 'model'] as const;

/** 요청 본문 검사: 객체여야 하고, 문자열 칸에 다른 값(숫자·null 등)이 오면 400. */
function checkInput<T extends BotInput & { id?: string }>(raw: T): T {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError('invalid', 'bad_body', '봇 정보는 객체여야 해요.');
  }
  for (const f of STRING_FIELDS) {
    const v = (raw as Record<string, unknown>)[f];
    if (v !== undefined && typeof v !== 'string')
      throw new AppError('invalid', 'bad_field', `${f}는 문자열이어야 해요.`);
  }
  return raw;
}
