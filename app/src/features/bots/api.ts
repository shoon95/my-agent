import { request } from '@/shared/api/client';

/** 도구를 쓰는 단계. 느슨한 것부터 엄격한 것 순서: 바로 쓰기, 가벼운 모델 확인 후, 내 승인 후, 끔 */
export type ToolLevel = 'always' | 'review' | 'ask' | 'block';
export type ToolGrant = { name: string; level: ToolLevel };
export type ModelId = 'haiku' | 'sonnet' | 'opus';

/** server/src/modules/bots/routes.ts가 주는 봇(registry.ts의 Bot과 이 봇이 쓸 연결 id) */
export type Bot = {
  id: string;
  name: string;
  /** 짧은 역할 이름(예: 조사) */
  title: string;
  /** 무슨 일을 맡는지. 비서가 일을 맡길 봇을 고를 때 본다. */
  description: string;
  systemPrompt: string;
  tools: ToolGrant[];
  model: string;
  builtin: boolean;
  /** 이 봇이 쓸 연결 id(id 순) */
  connectionIds: number[];
  createdAt: number;
  updatedAt: number;
};

/** 고를 수 있는 도구. floor보다 느슨한 단계는 고를 수 없다. */
export type ToolOption = { name: string; label: string; summary: string; default: ToolLevel; floor: ToolLevel; defaultFor?: 'all' | string[] };
export type ModelOption = { id: ModelId; label: string; summary: string };
export type BotOptions = { tools: ToolOption[]; models: ModelOption[] };

/** 만들기·고치기에 보내는 항목 */
export type BotInput = Pick<Bot, 'name' | 'title' | 'description' | 'tools' | 'model'> & { systemPrompt?: string };

export const botsApi = {
  bots: (token: string) => request<{ bots: Bot[] }>('/v1/bots', { token }),
  options: (token: string) => request<BotOptions>('/v1/bot-options', { token }),
  /** 오류: 400 missing·bad_tools·below_floor·bad_id, 409 exists */
  create: (token: string, body: BotInput) => request<{ bot: Bot }>('/v1/bots', { method: 'POST', body, token }),
  /** 준 항목만 바꾼다. */
  updateBot: (token: string, botId: string, body: Partial<BotInput>) =>
    request<{ bot: Bot }>(`/v1/bots/${encodeURIComponent(botId)}`, { method: 'PATCH', body, token }),
  /** 지침·도구·모델·역할을 복사한다. 예약은 꺼진 채 옮기고 대화·기억·연결은 옮기지 않는다. */
  clone: (token: string, botId: string, name: string) =>
    request<{ bot: Bot; routinesCopied: number }>(`/v1/bots/${encodeURIComponent(botId)}/clone`, {
      method: 'POST',
      body: { name },
      token,
    }),
};
