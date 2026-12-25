import { isConversationalRun, STEERING_CONTINUATION_PROMPT } from "../runs/run-state.js";

export const DISMISSED_SECRET_PROMPT = "The user dismissed this request.";
const CHOICE = "Selected choice ";
const ANSWER = "\nAnswer: ";

/** A picked choice, as the resumed run reads it. */
export function choicePrompt(id: string, label: string): string {
  return `${CHOICE}${id}: ${label}`;
}

/**
 * A conversational run's request and earlier answers stay in thread history, so its resumed
 * attempt gets just the answer. A background run's prompt never reaches the thread, so it keeps
 * its instructions and every earlier answer; otherwise the resumed attempt forgets them.
 */
export function resumePrompt(
  run: { trigger: string; task?: { prompt: string } | null },
  question: string,
  answer: string,
): string {
  if (isConversationalRun(run.trigger)) return answer;
  // 물음은 한 문단이고, 지시가 비어도 그 앞의 빈 줄은 남긴다. 그래야 어디부터 덧붙인 글인지 알 수
  // 있다(`promptWithoutAnswers`).
  const asked = question.trim().replace(/\n\s*\n/g, "\n");
  return `${run.task?.prompt.trimEnd() ?? ""}\n\n${asked}${ANSWER}${answer}`;
}

const PRODUCT_WORDS = [DISMISSED_SECRET_PROMPT, STEERING_CONTINUATION_PROMPT];

/**
 * 이어 가는 작업의 지시에서 사람에게 보여 줄 말. 봇에게만 붙인 물음과 답을 뺀다. 제품이 봇에게만 하는 말과,
 * 카드가 가린 값이 들어 있을 수 있는 고른 답은 빈 글로 준다.
 */
export function promptWithoutAnswers(trigger: string, prompt: string): string {
  if (isConversationalRun(trigger))
    return PRODUCT_WORDS.includes(prompt) || prompt.startsWith(CHOICE) ? "" : prompt;
  const paragraphs = prompt.split("\n\n");
  const asked = paragraphs.findIndex((text, index) => index > 0 && text.includes(ANSWER));
  return asked < 0 ? prompt : paragraphs.slice(0, asked).join("\n\n");
}
