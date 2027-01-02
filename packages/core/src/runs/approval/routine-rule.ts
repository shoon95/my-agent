import { isRecord } from "../../primitives/records.js";

const ROUTINE_RULE_PREFIX = "routine-tool/";

/** 자동 실행 하나에만 맞는 도구 규칙의 값. */
export function routineToolRuleValue(toolName: string, routineId: string): string {
  return ROUTINE_RULE_PREFIX + JSON.stringify([toolName, routineId]);
}

export function parseRoutineToolRuleValue(
  value: string,
): { tool: string; routineId: string } | undefined {
  if (!value.startsWith(ROUTINE_RULE_PREFIX)) return undefined;
  try {
    const parts: unknown = JSON.parse(value.slice(ROUTINE_RULE_PREFIX.length));
    if (!Array.isArray(parts)) return undefined;
    const [tool, routineId] = parts;
    return typeof tool === "string" && typeof routineId === "string"
      ? { tool, routineId }
      : undefined;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

/** 이 호출이 바꾸는 자동 실행 하나의 규칙 값. 대상이 없으면 undefined. */
export function routineToolRuleFor(toolName: string, request: unknown): string | undefined {
  if (toolName !== "schedule_update" || !isRecord(request)) return undefined;
  const id = typeof request.routineId === "string" ? request.routineId.trim() : "";
  return id ? routineToolRuleValue(toolName, id) : undefined;
}
