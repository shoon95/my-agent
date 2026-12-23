// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { MessageBlock, OutgoingDraftValues } from "@rakazo/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../../lib/query/rpc", () => ({ rpc: {}, selectedSpaceId: () => null }));

import { OutgoingDraftCard } from "./OutgoingDraftCard";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

async function render(values: OutgoingDraftValues, answered = false) {
  const block: Extract<MessageBlock, { kind: "ask" }> = {
    kind: "ask",
    text: "Mail",
    status: answered ? "answered" : "pending",
    ...(answered ? { answer: "allow" } : {}),
    outgoingDraft: { source: "Mail", keys: { body: "body" }, values },
  };
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <OutgoingDraftCard
          key={values.kind}
          block={block}
          canAnswer
          onAnswer={async () => undefined}
        />
      </QueryClientProvider>,
    ),
  );
}

/** The recipient between the fields and the button that sends them. */
const line = () =>
  /^To: .*/.exec(container.querySelector("fieldset")!.nextElementSibling!.textContent!)?.[0];

it("names the recipient above Send, as it is now", async () => {
  const mail = { kind: "email" as const, to: "a@example.test", subject: "Hi", body: "Hello" };
  await render(mail);
  expect(line()).toBe("To: a@example.test");
  // In a language read right to left, 1@a.example would show as a.example@1.
  expect(container.querySelector('bdi[dir="ltr"]')?.textContent).toBe("a@example.test");
  await act(async () => {
    const to = container.querySelector<HTMLTextAreaElement>("label + div > textarea")!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      to,
      "b@example.test",
    );
    to.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(line()).toBe("To: b@example.test");

  await render(mail, true);
  expect(line()).toBeUndefined();
  await render({ kind: "post", body: "Hello" });
  expect(container.querySelector("button")?.textContent).toBe("Post");
  expect(line()).toBeUndefined();
});
