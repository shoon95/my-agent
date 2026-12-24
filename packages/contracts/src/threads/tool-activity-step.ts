import * as z from "zod";

/** The kinds of work an app has its own words for. Every other tool is "other". */
export const TOOL_ACTIVITY_STEP_KINDS = [
  "search",
  "web",
  "command",
  "yourComputer",
  "computer",
  "file",
  "memory",
  "skill",
  "page",
  "helper",
  "bot",
  "group",
  "space",
  "routine",
  "mail",
  "calendar",
  "app",
  "other",
] as const;
export type ToolActivityStepKind = (typeof TOOL_ACTIVITY_STEP_KINDS)[number];

/** What a tool's status line is about, so an app can say it in its own language. */
export const ToolActivityStep = z.object({
  /** One of TOOL_ACTIVITY_STEP_KINDS, or a kind only a newer server knows. */
  kind: z.string(),
  /** The connected app the tool belongs to. */
  app: z.string().optional(),
  /** What the line names, as it is: a site, a person's own title, an app's tool. */
  name: z.string().optional(),
});
export type ToolActivityStep = z.infer<typeof ToolActivityStep>;
