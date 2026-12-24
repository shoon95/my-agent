import { i18n } from "@lingui/core";
import {
  MODEL_OUTPUT_CUT_ERROR,
  MODEL_REQUEST_LIMIT_ERROR,
  normalizeRunError,
  TEMPORARY_CHAT_CLAUDE_CODE_OLD_ERROR,
  TEMPORARY_CHAT_CLAUDE_CODE_SIGN_IN_ERROR,
  TEMPORARY_CHAT_CLI_MODEL_ERROR,
} from "@rakazo/core";
import { afterEach, expect, it } from "vitest";
import { translateRunError } from "./run-error";
import { errorText } from "./user-error";

afterEach(() => {
  i18n.activate("en");
});

it("translates connection limits while keeping model recovery", () => {
  const translated = "Das Anfragelimit dieser Verbindung ist zu niedrig. Wähle ein anderes Modell.";
  i18n.load("de", { [MODEL_REQUEST_LIMIT_ERROR]: translated });
  i18n.activate("de");
  expect(
    normalizeRunError(MODEL_REQUEST_LIMIT_ERROR, translateRunError, i18n.locale),
  ).toMatchObject({
    summary: translated,
    recovery: "model",
  });
});

it("translates why a model cannot answer a temporary chat, on opening it and on a message", () => {
  const translated = {
    [TEMPORARY_CHAT_CLI_MODEL_ERROR]: "Dieses Modell läuft über eine angemeldete App.",
    [TEMPORARY_CHAT_CLAUDE_CODE_SIGN_IN_ERROR]: "Der Server braucht ein Setup-Token.",
    [TEMPORARY_CHAT_CLAUDE_CODE_OLD_ERROR]: "Claude Code auf diesem Server ist zu alt.",
  };
  i18n.load("de", translated);
  i18n.activate("de");
  for (const [error, summary] of Object.entries(translated))
    expect(normalizeRunError(error, translateRunError, i18n.locale)).toMatchObject({
      summary,
      recovery: "model",
    });
  // 여는 요청의 거절은 코드로 안다. 서버의 글이 바뀌어도 번역된 까닭이 나온다.
  for (const [code, message] of [
    ["TEMPORARY_CHAT_MODEL", TEMPORARY_CHAT_CLI_MODEL_ERROR],
    ["TEMPORARY_CHAT_SETUP_TOKEN", TEMPORARY_CHAT_CLAUDE_CODE_SIGN_IN_ERROR],
  ] as const)
    expect(errorText({ code, message: "Reworded by the server." })).toBe(translated[message]);
});

it("uses the active Lingui catalog for shared run errors", () => {
  i18n.load("de", {
    "Your model provider": "Dein Modellanbieter",
    "{provider} is rate limiting requests. Try again shortly.":
      "{provider} drosselt Anfragen. Versuche es gleich noch einmal.",
  });
  i18n.activate("de");
  expect(
    normalizeRunError(
      '429: {"message":"API key rate limit exceeded"}',
      translateRunError,
      i18n.locale,
    ).summary,
  ).toBe("Dein Modellanbieter drosselt Anfragen. Versuche es gleich noch einmal.");
});

it("translates the summary of a reply cut off at the output limit", () => {
  i18n.load("de", {
    [MODEL_OUTPUT_CUT_ERROR]:
      "Das Modell hat sein Ausgabelimit erreicht, bevor es die Antwort fertig geschrieben hat.",
  });
  i18n.activate("de");
  expect(normalizeRunError(MODEL_OUTPUT_CUT_ERROR, translateRunError, i18n.locale)).toMatchObject({
    summary:
      "Das Modell hat sein Ausgabelimit erreicht, bevor es die Antwort fertig geschrieben hat.",
    recovery: "model",
  });
});

it("translates the summary of an internal server error", () => {
  i18n.load("de", {
    "Something went wrong. Try again.": "Etwas ist schiefgelaufen. Versuche es erneut.",
  });
  i18n.activate("de");
  expect(normalizeRunError("Internal server error", translateRunError, i18n.locale)).toMatchObject({
    summary: "Etwas ist schiefgelaufen. Versuche es erneut.",
    details: "Internal server error",
  });
});

it("keeps the English summary of an internal server error when nothing is translated", () => {
  expect(normalizeRunError("Internal server error", translateRunError, "en").summary).toBe(
    "Something went wrong. Try again.",
  );
});

it("translates a summary the server already put into words", () => {
  i18n.load("ko", {
    "Your model provider": "모델 회사",
    "Your OpenRouter": "OpenRouter",
    "{provider} rejected the API key. Check your connection settings.":
      "{provider}에서 API 키를 거절했어요.",
    "{provider} key hit its daily limit.": "{provider} 키의 하루 한도를 다 썼어요.",
    "{summary} Resets {date}.": "{summary} {date}에 다시 채워져요.",
    "Connect a model in Settings before running bots.": "먼저 모델을 연결하세요.",
  });
  i18n.activate("ko");
  const said = [
    "Your model provider rejected the API key. Check your connection settings.",
    "Your OpenRouter key hit its daily limit. Resets Dec 26.",
    "Connect a model in Settings before running bots.",
  ];
  const translated = [
    "모델 회사에서 API 키를 거절했어요.",
    "OpenRouter 키의 하루 한도를 다 썼어요. 12월 26일에 다시 채워져요.",
    "먼저 모델을 연결하세요.",
  ];
  expect(said.map((message) => errorText(new Error(message)))).toEqual(translated);
  // The phone words an error when it arrives, and the screen that shows it does so again.
  expect(translated.map((message) => errorText(message))).toEqual(translated);
  // A sentence of someone else's stays whole, even when it opens or ends alike.
  for (const message of ["Your model provider is closed.", "Quota used. Resets Dec 26."])
    expect(errorText(message)).toBe(message);
});
