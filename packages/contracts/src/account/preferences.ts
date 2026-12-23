import * as z from "zod";

/** Null leaves the choice with the device, including its existing saved preference. */
export const ChatPreferencesSchema = z.object({
  composerModelPicker: z.boolean().nullable().default(null),
  streamReplies: z.boolean().nullable().default(null),
});
export type ChatPreferences = z.infer<typeof ChatPreferencesSchema>;

export const ChatPreferencesPatchSchema = z.strictObject({
  composerModelPicker: z.boolean().optional(),
  streamReplies: z.boolean().optional(),
});
export type ChatPreferencesPatch = z.infer<typeof ChatPreferencesPatchSchema>;

const MinuteOfDaySchema = z.number().int().min(0).max(1439);

/**
 * When pushes wait, in minutes after midnight in the account's time zone. An end before the start
 * is the next day.
 */
const QuietHoursSchema = z
  .strictObject({ start: MinuteOfDaySchema, end: MinuteOfDaySchema })
  .refine(({ start, end }) => start !== end, { message: "Quiet hours need a different end" });
export type QuietHours = z.infer<typeof QuietHoursSchema>;

/** Quiet hours with the zone to read them in, for a phone that decides on its own. */
export const ZonedQuietHoursSchema = QuietHoursSchema.safeExtend({ timezone: z.string() });

export const AccountChatPreferencesSchema = ChatPreferencesSchema.extend({
  unifiedInbox: z.boolean().optional(),
  // Older servers omit this field, so clients can hide the unsupported switch.
  notificationSounds: z.boolean().optional(),
  // Account-only, like the sound switch: a bot never turns off the link prompt for its owner.
  openLinksWithoutPrompt: z.boolean().optional(),
  // Null when off. Older servers omit it, as they do the sound switch.
  quietHours: QuietHoursSchema.nullable().optional(),
});

export const AccountChatPreferencesPatchSchema = ChatPreferencesPatchSchema.extend({
  unifiedInbox: z.boolean().optional(),
  notificationSounds: z.boolean().optional(),
  openLinksWithoutPrompt: z.boolean().optional(),
  quietHours: QuietHoursSchema.nullable().optional(),
});
export type AccountChatPreferencesPatch = z.infer<typeof AccountChatPreferencesPatchSchema>;

/**
 * Deprecated account-level setting. Per-bot rendering uses avatarSet. Kept for older
 * app versions; the legacy settings endpoint still always reports "organic".
 */
export const AvatarStyleSchema = z.enum(["robot", "organic"]);

/** True for an IANA timezone this runtime can format in, such as "Pacific/Auckland". */
export function isValidTimeZone(value: string): boolean {
  // Intl also accepts fixed offsets, which are not IANA timezone names.
  if (/^[+-]/.test(value)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const TimeZoneSchema = z
  .string()
  .min(1)
  .max(64)
  .refine(isValidTimeZone, { message: "Unknown timezone" });

/** An app language code, such as "es", "pt-BR" or "zh-TW". */
export const AppLocaleSchema = z.enum([
  "en",
  "de",
  "ko",
  "tr",
  "hi",
  "pt-BR",
  "zh-CN",
  "zh-TW",
  "es",
  "ru",
  "fr",
  "ar",
  "he",
  "id",
  "it",
  "nl",
  "ja",
  "pl",
  "th",
  "uk",
  "vi",
]);
