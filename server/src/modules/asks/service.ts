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
 * 묻기 카드에 답한다. 없는 카드면 undefined. 카드·버튼 검사(만료·이미 답함·없는 버튼)를 먼저, 그다음 한도를 본다.
 * 답을 적고 "질문·고른 답"을 그 봇에게 사용자 메시지로 보낸다(실행이 기록되면 돌아오고, 답은 기다리지 않는다).
 * 보내기가 바로 실패하면(봇이 없음 등) 답을 되돌리고 오류를 던진다. 보낸 뒤에만 remember를 기억에 남긴다(실패해도 답하기는 성공).
 */
export function answerAsk(d: AnswerDeps, id: number, choice: unknown, now = Date.now()): Ask | undefined {
  if (typeof choice !== 'number' || !Number.isInteger(choice))
    throw new AppError('invalid', 'bad_choice', 'choice는 고른 버튼의 번호(0부터)예요.');
  if (!d.asks.answerable(id, choice, now)) return undefined;
  d.chat.admit();
  const ask = d.asks.answer(id, choice, now) as Ask;
  let sent: Promise<unknown>;
  try {
    sent = d.chat.send(answerText(ask), undefined, ask.botId);
  } catch (e) {
    d.asks.reopen(id);
    throw e;
  }
  sent.catch((e) => console.error('카드 답 처리 실패:', (e as Error).message));
  // 답과 후속 실행은 이미 정해졌으니, 기억 저장이 실패해도 답하기는 성공으로 둔다(대화 뒤 기억 추출이 다시 본다).
  const remember = ask.options[choice]?.remember;
  try {
    if (remember) d.remember(remember);
  } catch (e) {
    console.error('카드 답 기억 실패:', (e as Error).message);
  }
  d.publish(ask);
  return ask;
}
