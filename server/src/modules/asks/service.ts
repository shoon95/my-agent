import { AppError } from '../../core/errors.ts';
import { type Ask, type AskStore, answerText } from './store.ts';

/** 답하기가 쓰는 것 */
export type AnswerDeps = {
  asks: AskStore;
  /** 고른 답을 봇에게 사용자 메시지로 보낸다. admit은 카드를 바꾸기 전에 불러 한도면 거절한다. */
  chat: { admit(): void; send(text: string, listener: undefined, botId: string): Promise<unknown> };
  /** 고른 버튼의 remember 문장을 기억에 남긴다. 새로 남겼으면 되돌리는 함수를, 이미 있던 기억이면 null을 돌려준다. */
  remember: (content: string) => (() => void) | null;
  /** 답한 카드를 이벤트 채널로 알린다. */
  publish: (ask: Ask) => void;
};

/**
 * 묻기 카드에 답한다. 없는 카드면 undefined. 카드·버튼 검사(만료·이미 답함·없는 버튼)를 먼저, 그다음 한도를 본다.
 * 답을 적고 "질문·고른 답"을 그 봇에게 사용자 메시지로 보낸다(실행이 기록되면 돌아오고, 답은 기다리지 않는다).
 * 고른 버튼의 remember는 카드를 바꾸기 전에 기억에 남긴다. 저장이 실패하면 카드는 그대로 열려 있어 다시 고를 수 있다
 * (같은 기억은 두 번 들어가지 않는다). 보내기가 바로 실패하면(봇이 없음 등) 이번에 새로 남긴 기억도 지우고 답을 되돌린 뒤
 * 오류를 던진다(다시 열린 카드에서 다른 답을 골라도 처음 고른 답의 기억이 남지 않게. 원래 있던 같은 기억은 건드리지 않는다).
 */
export function answerAsk(d: AnswerDeps, id: number, choice: unknown, now = Date.now()): Ask | undefined {
  if (typeof choice !== 'number' || !Number.isInteger(choice))
    throw new AppError('invalid', 'bad_choice', 'choice는 고른 버튼의 번호(0부터)예요.');
  if (!d.asks.answerable(id, choice, now)) return undefined;
  d.chat.admit();
  // 봇에게 "기억으로 남겼어요"라고 알리기 전에 저장부터 확인한다.
  const remember = d.asks.get(id, now)?.options[choice]?.remember;
  const undo = remember ? d.remember(remember) : null;
  const ask = d.asks.answer(id, choice, now) as Ask;
  let sent: Promise<unknown>;
  try {
    sent = d.chat.send(answerText(ask), undefined, ask.botId);
  } catch (e) {
    undo?.();
    d.asks.reopen(id);
    throw e;
  }
  sent.catch((e) => console.error('카드 답 처리 실패:', (e as Error).message));
  d.publish(ask);
  return ask;
}
