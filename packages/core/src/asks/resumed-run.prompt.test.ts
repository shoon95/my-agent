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

  it("keeps instructions that hold an answer of their own", () => {
    const quiz = "Ask me this.\nAnswer: Paris";
    expect(promptWithoutAnswers("routine", quiz)).toBe(quiz);
  });

  it("gives people what they typed in a chat, not a choice that may hold a hidden value", () => {
    const chat = (answer: string) =>
      promptWithoutAnswers("user", resumed("user", "Plan dinner.", "Who?", answer));
    expect(chat(choicePrompt("choice-1", "use hidden-value"))).toBe("");
    expect(chat("Us\nAnswer: maybe")).toBe("Us\nAnswer: maybe");
    expect(chat(DISMISSED_SECRET_PROMPT)).toBe("");
  });
});
