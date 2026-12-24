import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import type { ThreadMessage, ToolActivityStep } from "@rakazo/contracts";
import { toolNameFromLabel } from "@rakazo/core";
import { identityLabels } from "../identity-display.js";
import { modelRetryLabel } from "../run-error.js";
import { workspaceAppLabel } from "../workspace-apps.js";

/** What a bot at work is doing: a retry, its tool's step, its own words, else its last step. */
export function workingLabel(
  activity: (Parameters<typeof modelRetryLabel>[0] & StatusLine) | undefined,
  messages: Parameters<typeof workingFallback>[0],
  routine?: string,
) {
  const text = activity?.text.trim();
  return (
    modelRetryLabel(activity) ??
    (text ? stepLabel(text, activity?.step) : workingFallback(messages, routine))
  );
}

type StatusLine = { text: string; step?: ToolActivityStep };

function stepLabel(text: string, step: ToolActivityStep | undefined) {
  // The server writes its line in English, which says more than the shared words do. Only a line
  // that is a tool's bare name ("Using get_current_location") says less.
  if (!step || (i18n.locale === "en" && !/^Using \S+$/.test(text))) return text;
  return [stepPhrase(step), step.name && isolated(step.name)].filter(Boolean).join(" · ");
}

function stepPhrase({ kind, app }: ToolActivityStep) {
  switch (kind) {
    case "search":
      return t`Searching the web`;
    case "web":
      return t`Browsing the web`;
    case "command":
      return t`Running a command`;
    case "yourComputer":
      return t`Working on your computer`;
    default:
      // Some languages put the name first, where `dir="auto"` would take the line's direction from it.
      if (app) return t`Working in ${isolated(app)}`.replace(/^\u2068/, "\u200e\u2068");
      return [t`Working`, stepNoun(kind)].filter(Boolean).join(" · ");
  }
}

function stepNoun(kind: string) {
  switch (kind) {
    case "computer":
      return t`Computer`;
    case "file":
      return t`File`;
    case "memory":
      return t`Memory`;
    case "skill":
      return t`Skill`;
    case "page":
      return t`Page`;
    case "helper":
      return identityLabels().subagent;
    case "bot":
    case "group":
    case "space":
    case "routine":
      return identityLabels()[kind];
    case "mail":
    case "calendar":
      return workspaceAppLabel(kind);
    default:
      return undefined;
  }
}

/** A name in another script keeps its direction to itself. */
const isolated = (name: string) => `\u2068${name}\u2069`;

/** Calls are recorded when they start. Name the last step without claiming it succeeded. */
function workingFallback(
  messages: readonly Pick<ThreadMessage, "id" | "blocks">[],
  routine?: string,
) {
  if (routine) return t`Running ${routine}…`;
  const live = messages.findLast((message) => message.id.startsWith("progress:"));
  const block = live?.blocks.findLast((item) => item.kind !== "thinking");
  const step = block?.kind === "steps" ? block.steps.at(-1) : undefined;
  if (!step) return t`Thinking…`;
  const name = toolNameFromLabel(step.label).toLowerCase();
  const count = step.count;
  switch (name) {
    case "web_search":
      return count > 1 ? t`Web searches · ${count}` : t`Last step · Web search`;
    case "web_fetch":
      return count > 1 ? t`Page requests · ${count}` : t`Last step · Web page request`;
    case "browser_navigate":
    case "browser_snapshot":
    case "browser_act":
      return t`Last step · Web browsing`;
    case "read_file":
    case "write_file":
    case "list_files":
      return t`Last step · Files`;
    case "shell":
    case "user_computer_shell":
      return t`Last step · Command`;
    default:
      return t`Putting it together`;
  }
}
