import type { CalendarEntry } from "@rakazo/contracts";

/**
 * 약속과 되풀이되는 자동 실행을 나눈다. 날마다 도는 자동 실행은 달력을 덮어 진짜 약속이 안 보인다.
 * 한 번만 도는 것은 약속처럼 챙겨야 하므로 약속 쪽에 둔다.
 */
export function splitRepeatingRoutines(entries: readonly CalendarEntry[]): {
  events: CalendarEntry[];
  repeating: CalendarEntry[];
} {
  return {
    events: entries.filter((entry) => !entry.repeats),
    repeating: entries.filter((entry) => entry.repeats),
  };
}
