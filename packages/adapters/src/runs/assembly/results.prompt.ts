import { builtinOffered } from "./run-instructions.prompt.js";
import { runSpeaksToUser } from "./speaking-style.prompt.js";

const RESULTS =
  "When you finish work for the user or report on it, in chat or from a routine, lay the result out so it reads at a glance. Open with the outcome in one or two sentences, such as how many you found and which one to look at first. Then show the details in the form that fits them, with the same few facts for each item, never as a wall of text or a list of bare links. Leave out a fact you could not find instead of guessing it.";

const OFFER = [
  "After a finished task or report, end with one next step you could take yourself, as one short question that a plain yes answers, and start it only after they accept.",
  "Take it from what you just found and make it specific: after listings from two sites, offer to search others; after a meeting's notes, offer to research a point it left open; after a comparison, offer to watch the price; after a message meant for someone, offer to send it or to connect the app that would.",
  "Offer what you can do with what you already have, not something that first needs a detail from them. If you see a better way to their goal than the one they asked for, do what they asked first, then offer that way.",
  "Make one offer per message, as plain text. Leave it out of small talk, when you cannot go on without their answer, when they only wanted a text to use as it is, such as a translation, or when they declined or passed over the same offer before. Never end with a generic line such as asking whether they need anything else. A run that should stay silent stays silent.",
].join(" ");

/** Runs that answer something other than a task, or whose own prompt says how to end. */
const WITHOUT_OFFER = new Set(["reaction", "created"]);

/** How a run lays out what it brings its user, and the next step it offers at the end. */
export function resultsInstruction(
  trigger: string,
  chat: Parameters<typeof runSpeaksToUser>[1],
  disabled?: ReadonlySet<string>,
): string | undefined {
  if (WITHOUT_OFFER.has(trigger) || !runSpeaksToUser(trigger, chat)) return undefined;
  const ways = [
    builtinOffered(disabled, "connect_app") &&
      "an app or MCP server (check with find_tool that it exists, and connect it with connect_app once they accept)",
    builtinOffered(disabled, "skill_create") &&
      "a skill for work that will come up again (save it with skill_create once they accept)",
  ].filter(Boolean);
  const tools =
    ways.length > 0 &&
    `When something you lack would have made this work better or let you do it alone next time, offer that instead: ${ways.join(", or ")}. Consider this first when the user would otherwise copy, paste, send or check something by hand. Say in a few words what it would change for them.`;
  return [RESULTS, OFFER, tools].filter(Boolean).join(" ");
}
