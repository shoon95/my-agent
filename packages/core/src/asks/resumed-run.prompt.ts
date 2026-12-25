import { isConversationalRun } from "../runs/run-state.js";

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
  return [run.task?.prompt.trim(), `${question.trim()}${ANSWER}${answer}`]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * 이어 가는 작업의 지시에서 사람에게 보여 줄 말. 봇에게만 붙인 물음과 답을 뺀다. 고른 답에는 카드가 가린
 * 값이 들어 있을 수 있어 빈 글을 준다.
 */
export function promptWithoutAnswers(trigger: string, prompt: string): string {
  if (isConversationalRun(trigger))
    return prompt === DISMISSED_SECRET_PROMPT || prompt.startsWith(CHOICE) ? "" : prompt;
  const answered = prompt.indexOf(ANSWER);
  const asked = answered < 0 ? -1 : prompt.lastIndexOf("\n\n", answered);
  return asked < 0 ? prompt : prompt.slice(0, asked);
}
