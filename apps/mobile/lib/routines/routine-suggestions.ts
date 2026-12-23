import { t } from "@lingui/core/macro";
import type { RoutineDraft } from "@rakazo/core";
import { presetFromCron } from "@rakazo/core";

export type RoutineSuggestion = {
  id: string;
  name: string;
  prompt: string;
  /** Daily, on weekdays or on Mondays: the schedule menus show any other day as raw cron. */
  cron: string;
  /** Said after the schedule: the app its instruction reads. */
  uses?: string;
};

/** Routines to start from, in the app's language. Each only fills in the form for a new one. */
export function routineSuggestions(): RoutineSuggestion[] {
  return [
    {
      id: "weather",
      name: t`Morning weather`,
      prompt: t`Give me today's weather and air quality in three or four lines, including when it might rain or snow and what to wear. If you don't know where I live, go by the main city in my time zone for today and ask me where I am.`,
      cron: "0 7 * * 1-5",
    },
    {
      id: "news",
      name: t`Three stories for you`,
      prompt: t`Share three new stories on topics I care about, each with a one-line summary and a link to the source. If you don't know my interests yet, share today's top three stories and ask what I'd like to follow.`,
      cron: "0 8 * * *",
    },
    {
      id: "week",
      name: t`The week ahead`,
      prompt: t`Read this week's events in Google Calendar and give me a short day-by-day overview. Point out my busiest days and the evenings I have free. Don't change any events.`,
      cron: "0 8 * * 1",
      uses: t`uses Google Calendar`,
    },
    {
      id: "replies",
      name: t`Emails waiting for my reply`,
      prompt: t`Find up to five emails in Gmail that arrived more than two days ago and that I haven't answered. Skip promotions and automated mail. Don't send any replies. If there are none, finish without a message.`,
      cron: "0 16 * * 1-5",
      uses: t`uses Gmail`,
    },
    {
      id: "shopping",
      name: t`Shopping list`,
      prompt: t`Look through our chats from the past week and turn what I said I need to buy into a shopping list. Leave out anything I already bought. Don't order anything. If there's nothing to buy, finish without a message.`,
      cron: "0 18 * * 1",
    },
    {
      // The answer starts a run that never sees this instruction, so the question carries the promise.
      id: "evening",
      name: t`Look back on the day`,
      prompt: t`Ask me one easy question about how my day went. In the same message, say that once I answer you'll sum it up in two or three lines and note anything I need to take care of tomorrow.`,
      cron: "0 22 * * *",
    },
  ];
}

/** What a suggestion fills in; the rest of the form stays as it is. */
export function suggestedRoutineDraft({
  name,
  prompt,
  cron,
}: RoutineSuggestion): Pick<RoutineDraft, "name" | "prompt" | "schedules"> {
  return { name, prompt, schedules: [presetFromCron(cron)] };
}
