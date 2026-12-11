import { AppError } from '../../core/errors.ts';
import { type Ask, type AskStore, answerText } from './store.ts';

/** 답하기가 쓰는 것 */
export type AnswerDeps = {
  asks: AskStore;
  /** 고른 답을 봇에게 사용자 메시지로 보낸다. admit은 카드를 바꾸기 전에 불러 한도면 거절한다. */
  chat: { admit(): void; send(text: string, listener: undefined, botId: string): Promise<unknown> };
  /** 고른 버튼의 remember 문장을 기억에 남긴다. */
  remember: (content: string) => void;
  /** 답한 카드를 이벤트 채널로 알린다. */
  publish: (ask: Ask) => void;
};

/**
 * 묻기 카드에 답한다. 없는 카드면 undefined. 한도·만료·이미 답함은 카드를 바꾸지 않고 오류를 던진다.
 * 답하면 remember를 기억에 남기고, "질문·고른 답"을 그 봇에게 사용자 메시지로 보내 이어서 일하게 한다(기다리지 않는다).
 */
export function answerAsk(d: AnswerDeps, id: number, choice: unknown, now = Date.now()): Ask | undefined {
  if (typeof choice !== 'number' || !Number.isInteger(choice))
    throw new AppError('invalid', 'bad_choice', 'choice는 고른 버튼의 번호(0부터)예요.');
  if (!d.asks.get(id, now)) return undefined;
  d.chat.admit();
  const ask = d.asks.answer(id, choice, now) as Ask;
  const remember = ask.options[choice]?.remember;
  if (remember) d.remember(remember);
  d.publish(ask);
  try {
    void d.chat
      .send(answerText(ask), undefined, ask.botId)
      .catch((e) => console.error('카드 답 전달 실패:', (e as Error).message));
  } catch (e) {
    // 봇이 지워졌으면 답은 카드에만 남는다.
    console.error('카드 답 전달 실패:', (e as Error).message);
  }
  return ask;
}
