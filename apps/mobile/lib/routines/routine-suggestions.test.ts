import { cronFromPreset, emptyRoutineDraft } from "@rakazo/core";
import { expect, it } from "vitest";
import { routineSaveRequest } from "./routine-draft";
import { routineSuggestions, suggestedRoutineDraft } from "./routine-suggestions";

it.each(routineSuggestions())("saves $id unchanged, on a schedule the menus show", (suggestion) => {
  const filled = suggestedRoutineDraft(suggestion);
  expect(filled.schedules.map(({ freq }) => freq)).not.toContain("Advanced");
  expect(filled.schedules.map(cronFromPreset)).toEqual([suggestion.cron]);
  const draft = { ...emptyRoutineDraft(), ...filled };
  expect(routineSaveRequest(draft, null, "bot-1", "Asia/Seoul")).toMatchObject({
    create: {
      name: suggestion.name,
      prompt: suggestion.prompt,
      crons: [suggestion.cron],
      timezone: "Asia/Seoul",
    },
  });
});
