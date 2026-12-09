import { request } from '@/shared/api/client';

/** server/src/modules/skills/store.ts의 SkillSummary. botIds는 이 스킬을 켠 봇들이다. */
export type SkillSummary = {
  id: number;
  name: string;
  /** 언제 쓰는 방법인지 */
  description: string;
  botIds: string[];
  updatedAt: number;
};

/** server/src/modules/skills/store.ts의 Skill(목록에는 본문이 없다) */
export type Skill = SkillSummary & { body: string; createdAt: number };

/** 만들기·고치기에 보내는 항목. 고칠 때 botIds를 주면 켠 봇을 그 목록으로 바꾼다. */
export type SkillInput = { name: string; description: string; body: string; botIds: string[] };

const path = (id: number) => `/v1/skills/${id}`;

export const skillsApi = {
  list: (token: string) => request<{ skills: SkillSummary[] }>('/v1/skills', { token }),
  get: (token: string, id: number) => request<{ skill: Skill }>(path(id), { token }),
  /** 오류: 400 bad_name·bad_description·bad_body_text·unknown_bot·bad_bots, 409 name_taken·skill_limit·bot_skill_limit */
  create: (token: string, body: SkillInput) => request<{ skill: Skill }>('/v1/skills', { method: 'POST', body, token }),
  /** 준 항목만 바꾼다. */
  update: (token: string, id: number, body: Partial<SkillInput>) => request<{ skill: Skill }>(path(id), { method: 'PATCH', body, token }),
  remove: (token: string, id: number) => request<{ ok: true }>(path(id), { method: 'DELETE', token }),
};
