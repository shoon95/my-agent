import type { QuietHours } from "@rakazo/contracts";

export const chatPreferencesSelect = {
  composerModelPicker: true,
  streamReplies: true,
} as const;

export const quietHoursSelect = { quietHoursStart: true, quietHoursEnd: true } as const;

export function readQuietHours(user: {
  quietHoursStart?: number | null;
  quietHoursEnd?: number | null;
}): QuietHours | null {
  const { quietHoursStart: start, quietHoursEnd: end } = user;
  return start == null || end == null ? null : { start, end };
}

/** The columns a save of quiet hours writes; none when it leaves them alone. */
export function quietHoursData(quietHours: QuietHours | null | undefined) {
  if (quietHours === undefined) return {};
  return { quietHoursStart: quietHours?.start ?? null, quietHoursEnd: quietHours?.end ?? null };
}
