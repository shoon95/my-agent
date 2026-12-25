import { describe, expect, it } from "vitest";
import {
  choicePrompt,
  DISMISSED_SECRET_PROMPT,
  promptWithoutAnswers,
  resumePrompt,
} from "./resumed-run.prompt.js";

const resumed = (trigger: string, prompt: string, question: string, answer: string) =>
  resumePrompt({ trigger, task: { prompt } }, question, answer);

describe("the prompt of a resumed run", () => {
  it.each(["routine", "webhook"])("gives people a %s run's instructions alone", (trigger) => {
    const once = resumed(
      trigger,
      "Plan dinner.\n\nKeep it cheap.",
      "Who?",
      choicePrompt("a", "Us"),
    );
    expect(once).toBe("Plan dinner.\n\nKeep it cheap.\n\nWho?\nAnswer: Selected choice a: Us");
    const twice = resumed(trigger, once, "Which cuisine?", "Italian");
    for (const prompt of ["Plan dinner.\n\nKeep it cheap.", once, twice])
      expect(promptWithoutAnswers(trigger, prompt)).toBe("Plan dinner.\n\nKeep it cheap.");
  });

  it("never shows people a question or its answer, whatever the instructions hold", () => {
    const answer = choicePrompt("choice-1", "use hidden-value");
    const shown = (prompt: string, question: string) =>
      promptWithoutAnswers("routine", resumed("routine", prompt, question, answer));
    const quiz = "Ask me this.\nAnswer: Paris";
    expect(promptWithoutAnswers("routine", quiz)).toBe(quiz);
    expect(shown(quiz, "Right?")).toBe(quiz);
    expect(shown("Plan dinner.", "Which room?\n\nIt seats ten.\n \nPick one.")).toBe(
      "Plan dinner.",
    );
    // 물음처럼 생긴 문단부터는 지시여도 보이지 않는다.
    expect(shown(`Plan dinner.\n\n${quiz}`, "Who?")).toBe("Plan dinner.");
    // 지시가 공백뿐이면 앞에 남는 말이 없다. 두 번 답한 뒤에도 그렇다.
    expect(shown(" ", "Which room?")).toBe("");
    expect(shown(resumed("routine", " ", "Which room?", answer), "Who?")).toBe("");
  });

  it("gives people what they typed in a chat, not a choice that may hold a hidden value", () => {
    const chat = (answer: string) =>
      promptWithoutAnswers("user", resumed("user", "Plan dinner.", "Who?", answer));
    expect(chat(choicePrompt("choice-1", "use hidden-value"))).toBe("");
    expect(chat("Us\nAnswer: maybe")).toBe("Us\nAnswer: maybe");
    expect(chat(DISMISSED_SECRET_PROMPT)).toBe("");
  });
});
