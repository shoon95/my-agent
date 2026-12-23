import { oc } from "@orpc/contract";
import { z } from "zod";

/** The languages two people can talk across, each in its own words. A new one goes only here. */
export const INTERPRETER_LANGUAGES = {
  ko: "한국어",
  en: "English",
  ja: "日本語",
  "zh-CN": "简体中文",
} as const;
export type InterpreterLanguage = keyof typeof INTERPRETER_LANGUAGES;

const InterpreterLanguageSchema = z.enum(
  Object.keys(INTERPRETER_LANGUAGES) as [InterpreterLanguage, ...InterpreterLanguage[]],
);

/** More than anyone says in the minute one turn lasts. */
export const INTERPRETER_MAX_CHARS = 2_000;

export const interpreterRpc = {
  interpreter: {
    /**
     * What one person said, for the other to read. It is not stored. `translation` is empty when
     * the words could not be understood: ask for them again rather than show a guess.
     */
    translate: oc
      .input(
        z
          .object({
            from: InterpreterLanguageSchema,
            to: InterpreterLanguageSchema,
            text: z.string().trim().min(1).max(INTERPRETER_MAX_CHARS),
          })
          .refine(({ from, to }) => from !== to, "Choose two different languages"),
      )
      .output(z.object({ translation: z.string() })),
  },
};
