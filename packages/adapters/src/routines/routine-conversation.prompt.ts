import { promptName } from "@rakazo/contracts";

/**
 * A scheduled task that came due during a long turn, handed to the run doing that turn. If that
 * run ends before reading it, the same text starts a run of its own.
 */
export function dueRoutineHandoverPrompt(routineName: string | null, prompt: string): string {
  const task = routineName
    ? `Your scheduled task "${promptName(routineName)}"`
    : "A scheduled task";
  return `${task} came due. Do it now:\n\n${prompt}`;
}

/** 위 지시에서 사람에게 보여 줄 말: 자동 실행의 지시. 다른 지시는 그대로 둔다. */
export function dueRoutineWords(prompt: string): string {
  return prompt.replace(
    /^(?:Your scheduled task ".*"|A scheduled task) came due\. Do it now:\n\n/,
    "",
  );
}
