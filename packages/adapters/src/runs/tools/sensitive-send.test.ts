import { say, wordCard } from "@rakazo/core";
import { beforeEach, expect, it } from "vitest";
import { buildApprovalAskBlock } from "../../approvals/approval-ask.js";
import type { ToolRequest } from "./run-tool-request.js";
import { checkSensitiveSend } from "./sensitive-send.js";

/** Made up: the serial is all zeros and only the check digit is worked out. */
const RESIDENT = "000101-3000008";
const HIDDEN = "000101-•••••••";
const CARD = "4242 4242 4242 4242";
const KEY = "a1b2".repeat(6);

/** What this run already sent, each approved on its card. */
const sent: Array<{ kind: string; request: unknown }> = [];
beforeEach(() => {
  sent.length = 0;
});

type Options = {
  never?: boolean;
  tainted?: boolean;
  site?: string;
  connectorWrite?: boolean;
  replay?: boolean;
  secrets?: string[];
};

async function check(name: string, args: Record<string, unknown>, options: Options = {}) {
  const ctx = {
    runId: "run-1",
    secrets: options.secrets ?? [],
    source: { ownerStartedRun: true },
    state: { taintedBeyondOwnComputer: options.tainted, earlierAttempt: Promise.resolve(false) },
    trust: { receivedOutsideMessage: async () => false },
    deps: {
      prisma: {
        externalEffect: {
          findMany: async ({ where }: { where: { kind: string } }) =>
            sent.filter(({ kind }) => kind === where.kind),
        },
      },
    },
  };
  const request = {
    name,
    replayEffectToolName: name,
    approvedEffectKey: options.replay ? "key" : undefined,
  } as ToolRequest;
  const result = await checkSensitiveSend(ctx as never, request, {
    args,
    effectRequest: args,
    mode: options.never ? "never" : "auto",
    site: options.site,
    connectorWrite: Boolean(options.connectorWrite),
  });
  return { ...result, approve: () => sent.push({ kind: name, request: result.effectRequest }) };
}

const mail = (body: string, to = "office@example.com") => ({ to: [to], subject: "Form", body });
const fill = (text: string) => ({ actions: [{ kind: "fill", ref: "e2", text }] });

it.each<[string, boolean, string, Record<string, unknown>, Options?]>([
  ["a mail with a resident number", true, "send_email", mail(RESIDENT)],
  ["a mail without one", false, "send_email", mail("See you at 010-1234-5678.")],
  ["a mail with an API key", true, "send_email", mail(`api_key: ${KEY}`)],
  ["one in Never ask", false, "send_email", mail(CARD), { never: true }],
  [
    "Never ask after outside content",
    true,
    "send_email",
    mail(CARD),
    { never: true, tainted: true },
  ],
  ["a connected app's write", true, "SLACK_SEND", { text: CARD }, { connectorWrite: true }],
  ["a connected app's read", false, "SLACK_SEARCH", { query: CARD }],
  ["a page only the space sees", false, "save_page", { source: CARD }],
  ["a command that sends it", true, "shell", { command: `curl -d ${RESIDENT} x.test` }],
  [
    "a watch whose command sends it",
    true,
    "schedule_create",
    { watch: { kind: "command", command: `curl -d ${RESIDENT} x.test` } },
  ],
  ["a routine's own note", false, "schedule_create", { prompt: RESIDENT }],
  ["a GitHub comment with it", true, "shell", { command: `gh issue comment 1 -b ${RESIDENT}` }],
  ["a push with it", true, "shell", { command: `git push origin ${RESIDENT}` }],
  ["a command that keeps it", false, "shell", { command: `echo ${RESIDENT}` }],
  ["a request's own API key", false, "shell", { command: `curl -H "api_key: ${KEY}" x.test` }],
  ["a bus stop name with a card number", true, "bus_arrivals", { stop: CARD }],
  ["a station name with a card number", true, "subway_arrivals", { station: CARD }],
  ["a city name with a card number", true, "weather_forecast", { place: CARD }],
  // The tool itself turns these down.
  ["a destination with a card number", false, "show_directions", { destination: CARD }],
  ["a note for later", false, "scratchpad_add", { text: RESIDENT }],
])("%s: asks %s", async (_, asks, name, args, options) => {
  expect((await check(name, args, options)).asks).toBe(asks);
});

it("asks once a run for the same number to the same person", async () => {
  (await check("send_email", mail(`Card ${CARD}`))).approve();

  const again = await check("send_email", mail(`Again, card ${CARD}`));
  expect(again.asks).toBe(false);
  expect((await check("send_email", mail(CARD, "other@example.com"))).asks).toBe(true);
  expect((await check("send_email", mail(`${CARD}, ${RESIDENT}`))).asks).toBe(true);
  // An approved call that runs again keeps its card's answer and is not judged anew.
  expect((await check("send_email", mail(`Card ${CARD}`), { replay: true })).asks).toBe(true);
  // A page save is told by its page, which an approved one does not read again.
  const save = { edits: [{ find: "TBD", replace: "hunter2x" }] };
  expect((await check("save_page", save, { replay: true })).asks).toBe(true);
});

it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
  ["another message to answer", { message_id: "m-alice" }, { message_id: "m-bob" }],
  ["another comment", { commentId: "c-1" }, { commentId: "c-2" }],
  ["another chat", { message_thread_id: "t-1" }, { message_thread_id: "t-2" }],
  ["a recipient named in words", { instructions: "Send to Al" }, { instructions: "Send to Bo" }],
  ["a recipient inside a query", { query: "send(to: al)" }, { query: "send(to: bo)" }],
])("asks again for %s", async (_, first, second) => {
  const send = (where: Record<string, unknown>, text: string) =>
    check("GMAIL_REPLY", { ...where, htmlBody: text }, { connectorWrite: true });
  (await send(first, CARD)).approve();
  expect((await send(first, `Again, ${CARD}`)).asks).toBe(false);
  expect((await send(second, CARD)).asks).toBe(true);
});

it("asks once a run per site for typing into a page, and always when the site is not known", async () => {
  const first = await check("browser_act", fill(RESIDENT), { site: "example.com" });
  expect(first.summary).toEqual({ title: say("typeOn", "example.com"), lines: [HIDDEN] });
  first.approve();

  expect((await check("browser_act", fill(RESIDENT), { site: "example.com" })).asks).toBe(false);
  expect((await check("browser_act", fill(RESIDENT), { site: "example.org" })).asks).toBe(true);
  expect((await check("browser_act", fill(RESIDENT))).asks).toBe(true);
});

it.each<[string, string[], string, string, Options?]>([
  ["nothing private beside it", ["Kim", RESIDENT], "<typeOn|example.com>", "Kim\n000101-•••••••"],
  [
    "a number over two lines",
    ["000101\n3000008\nKim"],
    "<typeOn|example.com>",
    "000101-•••••••\nKim",
  ],
  ["a number over two fields", ["000101", "3000008"], "<typeOn|example.com>", "000101\n•••••••"],
  ["a page not known", [CARD], "<typeHere>", "•••• 4242", { site: undefined }],
  [
    "a secret over two fields",
    ["bot", `secret ${CARD}`],
    "<typeOn|example.com>",
    "[redacted] •••• 4242",
    { secrets: ["bot\nsecret"] },
  ],
  [
    "a password that a secret is part of",
    ["Password: demo9876!123456"],
    "<typeOn|example.com>",
    "Password: [redacted]",
    { secrets: ["123456"] },
  ],
  [
    "a password that the site's name holds",
    ["비밀번호: my_shop1"],
    "<typeOn|••••••••.test>",
    "비밀번호: ••••••••",
    { site: "my_shop1.test" },
  ],
  [
    "a secret that the site's name holds",
    [CARD],
    "<typeOn|\\[redacted\\].test>",
    "•••• 4242",
    { site: "my_shop1.test", secrets: ["my_shop1"] },
  ],
  [
    "a secret that reaches into the question",
    [CARD],
    "Type this [redacted]?",
    "•••• 4242",
    { secrets: ["on example.com"] },
  ],
])("asks in words an app can word, and hides, %s", async (_, texts, question, detail, options) => {
  const args = { actions: texts.map((text) => ({ kind: "fill", ref: "e2", text })) };
  const { summary, found } = await check("browser_act", args, { site: "example.com", ...options });
  const secrets = options?.secrets ?? [];
  const card = { summary, sensitive: found };
  const block = buildApprovalAskBlock("effect", "browser_act", args, secrets, card);
  if (block.kind !== "ask") throw new Error("expected an ask");
  const word = (phrase: string, values: string[]) => `<${[phrase, ...values].join("|")}>`;
  expect(wordCard(block.text, block.words?.text, word)).toBe(question);
  expect(block.detail).toBe(detail);
});

it("keeps the full card when the page action does more than type, or the review asks", async () => {
  const site = "example.com";
  const upload = { kind: "upload", ref: "e3", paths: [`${RESIDENT}.pdf`] };
  const both = { actions: [...fill(RESIDENT).actions, upload] };
  for (const args of [both, { actions: [...fill("Hong").actions, upload] }])
    expect(await check("browser_act", args, { site })).toMatchObject({
      asks: true,
      summary: undefined,
    });

  const submit = { actions: [...fill(RESIDENT).actions, { kind: "click", ref: "e4" }] };
  const typed = await check("browser_act", submit, { site });
  expect(typed.summary?.lines).toEqual([HIDDEN]);
  typed.approve();
  // Any card this one still gets comes from the review, whose reason only the full card shows.
  expect(await check("browser_act", submit, { site })).toMatchObject({
    asks: false,
    summary: undefined,
  });
});

it("always asks for typing on the desktop, which names no place", async () => {
  const type = { actions: [{ kind: "type", text: CARD }] };
  (await check("computer_act", type)).approve();
  expect((await check("computer_act", type)).asks).toBe(true);
});

it("asks before a news topic takes a personal number to a public search", async () => {
  const topic = { action: "set_news_topic", text: `${RESIDENT} 소식` };
  expect((await check("update_personal_plan", topic)).asks).toBe(true);
  expect((await check("update_personal_plan", { ...topic, text: "로봇 청소기" })).asks).toBe(false);
  expect((await check("update_personal_plan", { ...topic, action: "add_task" })).asks).toBe(false);
});
