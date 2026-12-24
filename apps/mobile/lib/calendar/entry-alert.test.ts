import type { AlertButton } from "react-native";
import { expect, it, vi } from "vitest";
import { entryAlertButtons } from "./entry-alert";

const words = { more: "More", close: "Close" };
const actions = ["Open map", "Mark done", "Delete", "Open in CRM"].map((text) => ({ text }));
const texts = (buttons: AlertButton[]) => buttons.map(({ text }) => text);

it("shows every action at once where an alert has room for them", () => {
  const buttons = entryAlertButtons(actions, words, vi.fn(), Number.POSITIVE_INFINITY);
  expect(texts(buttons)).toEqual(["Open map", "Mark done", "Delete", "Open in CRM", "Close"]);
  expect(buttons.at(-1)).toMatchObject({ style: "cancel" });
  expect(texts(entryAlertButtons(actions.slice(1, 3), words, vi.fn(), 3))).toEqual([
    "Mark done",
    "Delete",
    "Close",
  ]);
});

it("reaches every action through More where an alert holds three buttons", () => {
  const pages: Array<ReturnType<typeof texts>> = [];
  const show = (rest: AlertButton[]) => {
    const buttons = entryAlertButtons(rest, words, show, 3);
    pages.push(texts(buttons));
    buttons.find(({ text }) => text === "More")?.onPress?.();
  };
  show(actions);
  expect(pages).toEqual([
    ["Open map", "More", "Close"],
    ["Mark done", "More", "Close"],
    ["Delete", "Open in CRM", "Close"],
  ]);
});
