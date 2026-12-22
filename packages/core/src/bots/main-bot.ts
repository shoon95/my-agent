/** The first bot's name, which marks a person's own assistant until they choose one. */
export const MAIN_BOT_NAME = "Chief";

/**
 * The person's own assistant among `bots`: the one they chose, and only that one, or else the one
 * named Chief, as the server decides whose turn reads their mail and schedule.
 */
export function mainBot<T extends { id: string; name: string }>(
  bots: readonly T[],
  chosenId: string | null | undefined,
): T | undefined {
  return bots.find((bot) => (chosenId ? bot.id === chosenId : bot.name === MAIN_BOT_NAME));
}
