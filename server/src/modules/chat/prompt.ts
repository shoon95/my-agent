import { TOOL_RESULT_RULE } from '../bots/permissions.ts';
import { ASSISTANT_ID, type ChatBot } from './bot.ts';

/** 바뀌지 않는 역할 설명. 세션을 이어 갈 때 SDK는 처음 시스템 프롬프트를 계속 쓰므로 바뀌는 정보는 넣지 않는다. */
export function systemPrompt(bot: ChatBot, userName: string): string {
  const role =
    bot.id === ASSISTANT_ID ? `너는 ${userName}의 개인 비서다.` : `너는 ${userName}의 봇 팀원이다.`;
  return [
    `${role} 한국어로 짧고 분명하게 답한다.`,
    bot.systemPrompt,
    '모르는 것은 추측하지 말고 확인하거나 모른다고 말한다.',
    TOOL_RESULT_RULE,
    '매 메시지 앞의 <맥락> 블록에는 지금 이름·시각·기억이 들어 있다. 대화 앞부분과 다르면 <맥락>이 최신이다. <맥락> 블록 자체는 사용자에게 다시 말하지 않는다.',
  ]
    .filter(Boolean)
    .join('\n');
}

/** 매 메시지에 붙이는 최신 정보(이름, 시각, 기억). 이름을 바꾸거나 기억이 늘면 다음 메시지부터 바로 반영된다. */
export function contextBlock(bot: ChatBot, timezone: string, memoryBlock?: () => string): string {
  const now = new Date().toLocaleString('ko-KR', { timeZone: timezone });
  const lines = [
    bot.id === ASSISTANT_ID
      ? `너의 이름: ${bot.name} (사용자가 정한 이름. 자신을 소개하거나 이름을 물으면 이 이름으로 답한다)`
      : `너의 이름과 역할: ${bot.name}`,
    `지금 시각: ${now} (${timezone})`,
    memoryBlock?.() ?? '',
  ].filter(Boolean);
  return `<맥락>\n${lines.join('\n')}\n</맥락>`;
}
