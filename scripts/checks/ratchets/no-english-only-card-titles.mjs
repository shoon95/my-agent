export const message =
  "An approval card asks in the app's language. Add the question to CARD_PHRASES in packages/core/src/runs/approval/card-words.ts and build the title with say(); types and tests then ask for its translations. The baseline counts the questions still shown in English.";

export const include = ["packages/adapters/src/**/*.ts"];

export const exclude = ["**/*.{test,prompt}.ts", "packages/adapters/src/runtime/**"];

// A line of code with a whole question in quotes: `Pay on ${site}?`. Only cards ask people here.
export const pattern = /^(?!\s*(?:\/\/|\*)).*(?:"[A-Z][^"]* [^"]*\?"|`[A-Z$][^`]* [^`]*[^`$]\?`)/m;
