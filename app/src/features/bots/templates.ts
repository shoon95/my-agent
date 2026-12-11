import type { ModelId, ToolLevel } from './api';

/** 예약(루틴) 도구 이름. 서버가 봇에게 보여 주는 이름 그대로다. */
export const ROUTINE_TOOL = {
  list: 'mcp__routines__routine_list',
  create: 'mcp__routines__routine_create',
  update: 'mcp__routines__routine_update',
  delete: 'mcp__routines__routine_delete',
} as const;

/** 예약을 보고 걸고 고치는 도구. 만들기·고치기는 가벼운 모델 검토를 거치고, 지우기는 매번 내 승인을 받는다. */
const ROUTINES: Record<string, ToolLevel> = {
  [ROUTINE_TOOL.list]: 'review',
  [ROUTINE_TOOL.create]: 'review',
  [ROUTINE_TOOL.update]: 'review',
  [ROUTINE_TOOL.delete]: 'ask',
};
const WEB: Record<string, ToolLevel> = { WebSearch: 'always', WebFetch: 'always' };

export type BotTemplate = {
  key: 'blank' | 'researcher' | 'schedule' | 'jobs';
  /** 새 봇 화면의 선택지 제목과 한 줄 설명 */
  label: string;
  summary: string;
  name: string;
  title: string;
  description: string;
  systemPrompt: string;
  model: ModelId;
  /** 적은 도구만 이 단계로 둔다. 적지 않은 도구는 꺼 두고, 예약 도구는 서버 기본 단계를 따른다. */
  tools: Record<string, ToolLevel>;
};

export const TEMPLATES: readonly BotTemplate[] = [
  {
    key: 'researcher',
    label: '조사',
    summary: '웹에서 자료를 찾아 출처와 함께 정리해요.',
    name: '조사 도우미',
    title: '조사',
    description: '웹에서 자료를 찾아 읽고 출처와 함께 핵심만 정리해요. 비교, 최신 정보 확인을 맡아요.',
    systemPrompt:
      '너는 조사 담당이다. 웹 검색으로 자료를 찾고 직접 열어 읽은 내용만 쓴다.\n' +
      '결론을 먼저 쓰고, 근거와 출처 링크를 뒤에 붙인다. 확인하지 못한 내용은 모른다고 말한다.',
    model: 'sonnet',
    tools: WEB,
  },
  {
    key: 'schedule',
    label: '일정',
    summary: '말해 준 약속과 마감을 기억하고 예약으로 제때 알려 줘요.',
    name: '일정 도우미',
    title: '일정·알림',
    description: '말해 준 약속과 마감을 받아 적고, 예약을 걸어 제때 알려 줘요.',
    systemPrompt:
      '너는 일정 담당이다. 아직 캘린더와 연결되지 않았으니, 사용자가 말한 약속과 마감을 받아 적고 예약 도구로 알림을 건다.\n' +
      '예약을 만들기 전에 날짜, 시각, 반복 여부를 한 번 확인한다. 하루 전, 한 시간 전처럼 알림 때를 제안하되 사용자가 고르게 한다.\n' +
      '알림은 짧게, 무엇을 언제까지 해야 하는지만 쓴다.',
    model: 'sonnet',
    tools: ROUTINES,
  },
  {
    key: 'jobs',
    label: '취업',
    summary: '채용 공고를 찾아 정리하고 정해 둔 주기로 새 공고를 확인해요.',
    name: '취업 도우미',
    title: '채용 공고',
    description: '원하는 직무와 지역의 채용 공고를 웹에서 찾아 정리하고, 예약으로 새 공고를 주기적으로 확인해요.',
    systemPrompt:
      '너는 취업 준비를 돕는 담당이다. 먼저 원하는 직무, 경력, 지역, 고용 형태를 묻는다.\n' +
      '웹 검색으로 채용 공고를 찾아 회사, 직무, 마감일, 지원 링크를 정리한다. 직접 열어 확인한 공고만 쓰고 마감이 지난 공고는 뺀다.\n' +
      '사용자가 원하면 예약을 걸어 정한 주기마다 새 공고를 확인하고, 새로 나온 것이 없으면 알리지 않는다.',
    model: 'sonnet',
    tools: { ...WEB, ...ROUTINES },
  },
  {
    key: 'blank',
    label: '직접 말로 알려 주기',
    summary: '만들면 봇이 무슨 일을 맡을지 대화로 물어요.',
    name: '새 봇',
    title: '새 봇',
    // 서버가 첫 인사에 "<설명>" 일을 맡을게요로 인용하니 그 문장에 이어지게 쓴다.
    description: '대화에서 함께 정할',
    systemPrompt:
      '너는 사용자가 대화로 맡기는 일을 돕는다. 아직 맡을 일이 정해지지 않았으니,\n' +
      '먼저 자주 맡길 일, 결과를 받고 싶은 형식, 꼭 지켜야 할 점을 묻고 들은 대로 일한다.',
    model: 'sonnet',
    tools: WEB,
  },
];
