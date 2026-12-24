import type { Message } from "@earendil-works/pi-ai";
import { USE_TOOL } from "../tools/bridge-tool-names.js";
import { READ_PHONE_HEALTH } from "./personal-health.tool-definition.js";

/** A call made through use_tool names the tool it ran only in the details. */
export function readHealthRecords(toolName: string, details: unknown): boolean {
  const viaUseTool = (details as { ranTool?: unknown } | undefined)?.ranTool;
  return (toolName === USE_TOOL ? viaUseTool : toolName) === READ_PHONE_HEALTH;
}

/** Whether this is the answer that carries the owner's health records to the model. */
export const holdsHealthRecords = (message: Pick<Message, "role">) => {
  const { role, toolName, details } = message as Partial<Extract<Message, { role: "toolResult" }>>;
  return role === "toolResult" && readHealthRecords(toolName ?? "", details);
};
