// @vitest-environment jsdom

import type { Bot } from "@rakazo/contracts";
import type { Deferred } from "@rakazo/core/test-async";
import { deferred, flush } from "@rakazo/core/test-async";
import type * as UiWeb from "@rakazo/ui-web";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SpeakingStyleSetting } from "./speaking-style-setting";

const toastError = vi.hoisted(() => vi.fn());
vi.mock("@rakazo/ui-web", async (importOriginal) => ({
  ...(await importOriginal<typeof UiWeb>()),
  toast: { error: toastError },
}));

let root: Root;
let setBot: (patch: Partial<Bot>) => void;
let saves: { style: Bot["speakingStyle"]; answer: Deferred<void> }[];

/** The shell: it holds the bot and puts what a save returned into it. */
function Panel({ initial, canEdit }: { initial: Partial<Bot>; canEdit: boolean }) {
  const [bot, change] = useState(initial);
  setBot = (patch) => change((current) => ({ ...current, ...patch }));
  return (
    <SpeakingStyleSetting
      bot={bot as Bot}
      canEdit={canEdit}
      onSave={async (patch) => {
        const answer = deferred<void>();
        saves.push({ style: patch.speakingStyle, answer });
        await answer.promise;
        setBot(patch);
      }}
    />
  );
}

const open = (initial: Partial<Bot>, canEdit = true) =>
  act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <Panel initial={{ id: "bot", ...initial }} canEdit={canEdit} />
      </QueryClientProvider>,
    ),
  );
const radios = () => [...document.querySelectorAll<HTMLElement>('[role="radio"]')];
/** What a screen reader calls a choice. */
const named = (radio: HTMLElement) =>
  document.getElementById(radio.getAttribute("aria-labelledby") ?? "");
const checked = () =>
  radios()
    .filter((radio) => radio.getAttribute("aria-checked") === "true")
    .map((radio) => named(radio)?.firstChild?.textContent);
const settle = (run: () => void) =>
  act(async () => {
    run();
    await flush();
  });
const press = (key: string) =>
  settle(() => {
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  toastError.mockReset();
  saves = [];
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

it("shows an answer in each style and saves the one picked", async () => {
  await open({ speakingStyle: "default" });
  expect(document.querySelector('[role="radiogroup"]')?.getAttribute("aria-label")).toBe(
    "Speaking style",
  );
  expect(radios().map((radio) => named(radio)?.textContent)).toEqual([
    expect.stringMatching(/^DefaultSuits its instructions .* tomorrow at 3 PM/),
    expect.stringMatching(/^PoliteYou have a dentist appointment/),
    expect.stringMatching(/^CasualYou've got the dentist/),
    expect.stringMatching(/^BriefDentist tomorrow, 3 PM/),
  ]);
  expect(checked()).toEqual(["Default"]);
  await settle(() => document.querySelectorAll("label")[2]!.click());
  expect(checked()).toEqual(["Casual"]);
  await settle(() => saves[0]!.answer.resolve());
  expect(checked()).toEqual(["Casual"]);
  expect(saves.map(({ style }) => style)).toEqual(["casual"]);
});

it("moves with the arrow keys while one saves, and writes only the last after it", async () => {
  await open({ speakingStyle: "default" });
  await settle(() => radios()[0]!.focus());
  for (const style of ["Polite", "Casual", "Brief"]) {
    await press("ArrowDown");
    expect(checked()).toEqual([style]);
    expect(document.activeElement).toBe(radios().find((radio) => radio.ariaChecked === "true"));
  }
  expect(saves.map(({ style }) => style)).toEqual(["polite"]);
  await settle(() => saves[0]!.answer.resolve());
  expect(checked()).toEqual(["Brief"]);
  await settle(() => saves[1]!.answer.resolve());
  expect(saves.map(({ style }) => style)).toEqual(["polite", "brief"]);
  expect(checked()).toEqual(["Brief"]);
});

it("goes back to what the server holds when a save fails, and says so", async () => {
  await open({ speakingStyle: "polite" });
  await settle(() => radios()[3]!.click());
  await settle(() => saves[0]!.answer.reject(new Error("")));
  expect(checked()).toEqual(["Polite"]);
  expect(toastError).toHaveBeenCalledExactlyOnceWith("Could not save");
});

it("still writes a style picked while an earlier one was failing", async () => {
  await open({ speakingStyle: "default" });
  await settle(() => radios()[1]!.click());
  await settle(() => radios()[3]!.click());
  await settle(() => saves[0]!.answer.reject(new Error("")));
  expect(saves.map(({ style }) => style)).toEqual(["polite", "brief"]);
  await settle(() => saves[1]!.answer.resolve());
  expect(checked()).toEqual(["Brief"]);
  expect(toastError).not.toHaveBeenCalled();
});

it("follows a style picked on another device", async () => {
  await open({ speakingStyle: "default" });
  await settle(() => setBot({ speakingStyle: "brief" }));
  expect(checked()).toEqual(["Brief"]);
  expect(saves).toEqual([]);
});

it("is read-only for someone who can only use the bot", async () => {
  await open({ speakingStyle: "casual" }, false);
  await settle(() => document.querySelectorAll("label")[0]!.click());
  expect(checked()).toEqual(["Casual"]);
  expect(saves).toEqual([]);
});

it("is left out when the server is too old to know styles", async () => {
  await open({});
  expect(document.body.textContent).toBe("");
});
