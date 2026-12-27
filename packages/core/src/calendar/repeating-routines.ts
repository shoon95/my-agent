import type { CalendarEntry } from "@rakazo/contracts";

/**
 * 약속과, 보고 있는 기간에 두 번 이상 도는 자동 실행을 나눈다. 날마다 도는 자동 실행은 달력을
 * 덮어 진짜 약속이 안 보인다. 한 번만 도는 것은 약속처럼 챙겨야 하므로 약속 쪽에 둔다.
 */
export function splitRepeatingRoutines(entries: readonly CalendarEntry[]): {
  events: CalendarEntry[];
  repeating: CalendarEntry[];
} {
  const runs = new Map<string, number>();
  for (const { routineId } of entries) {
    if (routineId) runs.set(routineId, (runs.get(routineId) ?? 0) + 1);
  }
  const events: CalendarEntry[] = [];
  const repeating: CalendarEntry[] = [];
  for (const entry of entries) {
    const repeats = entry.source === "routine" && (runs.get(entry.routineId ?? "") ?? 0) > 1;
    (repeats ? repeating : events).push(entry);
  }
  return { events, repeating };
}
