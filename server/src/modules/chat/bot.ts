import { defaultGrants, type ToolGrant } from '../bots/permissions.ts';

export const ASSISTANT_ID = 'assistant';

/** 대화에 필요한 봇 정보. BotRegistry의 Bot이 이 모양을 채운다. */
export type ChatBot = {
  id: string;
  name: string;
  description?: string;
  systemPrompt: string;
  tools: ToolGrant[];
  model: string;
};

/** 봇 정의가 없을 때(테스트 등) 쓰는 비서. 웹 검색과 페이지 읽기만 한다. */
export const FALLBACK_BOT: ChatBot = {
  id: ASSISTANT_ID,
  name: '비서',
  systemPrompt: '',
  tools: defaultGrants(['WebSearch', 'WebFetch']),
  model: '',
};
