import { readFileSync } from "node:fs";
import { cardRows, findSensitiveArgs, wordCard } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import { buildApprovalAskBlock } from "./approval-ask.js";
import { inSightOf, withoutStarts } from "./card-test-utils.js";

/** The card with each phrase in angle brackets, as an app would word it. */
function drawn(tool: string, args: Record<string, unknown>, secrets: string[] = [], why = "") {
  const sensitive = findSensitiveArgs(args);
  const options = { reviewReason: why, sensitive, timeZone: "Asia/Seoul" };
  const block = withoutStarts(buildApprovalAskBlock("effect", tool, args, secrets, options));
  const word = (phrase: string, values: string[]) => `<${[phrase, ...values].join(" ")}>`;
  return [
    wordCard(block.text, block.words?.text, word),
    ...cardRows(block.detail ?? "", block.words?.detail, word)
      .map(({ name, text }) => (name ? `${name}: ${text}` : text))
      // On every card here that hides instructions, since none was explained.
      .filter((line) => line !== "<whyUnexplained>"),
  ];
}

describe("the card of a built-in tool", () => {
  it.each<[string, Record<string, unknown>, string[]]>([
    [
      "generate_image",
      { prompt: "A boat at sunset", use_attached_images: true, images: ["a.png", "b.png"] },
      [
        "<generateImage>",
        "<description>: A boat at sunset",
        "<attachment>: <yes>",
        "<image>: a.png, b.png",
      ],
    ],
    [
      "generate_video",
      { prompt: "Waves", durationSeconds: 6 },
      ["<generateVideo>", "<seconds 6>", "<description>: Waves"],
    ],
    ["generate_video", { jobId: "job-1" }, ["<checkVideo>", "ID: job-1"]],
    ["generate_video", { durationSeconds: 6 }, ["<generateVideo>", "<seconds 6>"]],
    [
      "create_note",
      { title: "Shopping", text: "Milk\nEggs" },
      ["<createNote Shopping>", "<title>: Shopping", "<text>: Milk\nEggs"],
    ],
    [
      "send_mac_message",
      { chat: "chat-1", text: "Ten minutes late" },
      ["<sendMacMessage>", "<to>: chat-1", "<text>: Ten minutes late"],
    ],
    [
      "forget_memory",
      { id: "memory-1", entity: "Home", reason: "An old address" },
      ["<forgetMemory>", "ID: memory-1", "<category>: Home", "<reason>: An old address"],
    ],
    [
      "send_email",
      { to: ["Lee"], text: "Hi", markdown: true, inReplyTo: "mail-1" },
      ["<sendEmail Lee>", "<to>: Lee", "<text>: Hi", "Markdown: <yes>", "<reply>: mail-1"],
    ],
    [
      "draft_mac_mail",
      { to: ["Lee"], subject: "Plan", text: "Hi" },
      ["<draftMail Lee>", "<to>: Lee", "<subject>: Plan", "<text>: Hi"],
    ],
    // The folder stands before the command, as on the card of the person's own computer.
    [
      "shell",
      { command: "npm test", cwd: "/home/bot/site" },
      ["<runShell>", "<command>: cd /home/bot/site\nnpm test"],
    ],
    // This computer keeps the spaces, so `site ` is another folder than `site`.
    ["shell", { command: "ls", cwd: "site " }, ["<runShell>", '<command>: cd "site "\nls']],
    ["shell", { command: "ls", cwd: " " }, ["<runShell>", '<command>: cd " "\nls']],
    ["shell", { command: "ls", cwd: "" }, ["<runShell>", "<command>: ls"]],
    [
      "paid_request",
      { url: "https://example.test/pay", method: "POST", headers: { "x-id": "7" } },
      ["<paidRequest example.test>", "POST https://example.test/pay", '<headers>: {"x-id":"7"}'],
    ],
    ["claim_email_address", { name: "haru" }, ["<claimEmail>", "<name>: haru"]],
    [
      "feedback",
      { kind: "bug", description: "feedback" },
      ["<sendFeedback>", "<kind>: <bug>", "<description>: feedback"],
    ],
    ["feedback", { kind: "constructor" }, ["<sendFeedback>", "<kind>: constructor"]],
    [
      "delete_email",
      { ids: ["mail-1", "mail-2"] },
      ["<deleteEmail>", "<forGood>", "<kind>: <emailTrigger>", "ID: mail-1, mail-2"],
    ],
    [
      "delete_shared_memory",
      { path: "team.md" },
      ["<delete team.md>", "<forGood>", "<kind>: <memoryDocument>", "<name>: team.md"],
    ],
    [
      "forget_secret",
      { name: "shop_key" },
      ["<delete shop_key>", "<forGood>", "<kind>: <secret>", "<name>: shop_key"],
    ],
    [
      "remove_mcp_server",
      { name: "Notion" },
      ["<delete Notion>", "<forGood>", "<kind>: <mcpServer>", "<name>: Notion"],
    ],
    // The tool goes by the id where it has both.
    [
      "skill_delete",
      { name: "Plan", skillId: "skill-1" },
      ["<delete skill-1>", "<forGood>", "<kind>: <skill>", "<name>: Plan", "<skill> ID: skill-1"],
    ],
    ["skill_delete", {}, ["<allowTool Skill delete>", "<forGood>", "<kind>: <skill>"]],
    [
      "schedule_cancel",
      { name: "News", bot_name: "Haru" },
      ["<delete News>", "<forGood>", "<bot>: Haru", "<kind>: <routine>", "<name>: News"],
    ],
    [
      "secret_request",
      { name: "SHOP_KEY", url: "https://example.test/a?b=1", method: "POST", body: "{}" },
      [
        "<secretRequest example.test SHOP_KEY>",
        ...["<name>: SHOP_KEY", "URL: POST https://example.test/a?b=1", "<body>: {}"],
      ],
    ],
    // Without its name or the site, the question would not say what goes where.
    [
      "secret_request",
      { url: "http://a.test" },
      ["<allowTool Secret request>", "URL: http://a.test"],
    ],
    [
      "secret_request",
      { name: "K", url: "a" },
      ["<allowTool Secret request>", "<name>: K", "URL: a"],
    ],
    [
      "service_call",
      { service: "flights", query: { a: 1 }, max_cost_usd: 0.05 },
      ["<paidService flights $0.05>", "<name>: flights", '<input>: {"a":1}'],
    ],
    // What it may cost stays on the card where the question does not say it.
    [
      "service_call",
      { service: "", max_cost_usd: 2 },
      ["<allowTool Service call>", "Max cost usd: 2"],
    ],
    [
      "cloud_agent_launch",
      { prompt: "Fix it", repository: "https://example.test/a", openPr: true },
      [
        "<allowOwn Cloud agent launch>",
        ...["<eventField repository>: https://example.test/a", "<pullRequest>: <yes>"],
      ],
    ],
    [
      "cloud_agent_reply",
      { id: "agent-1", prompt: "Run it" },
      ["<allowOwn Cloud agent reply>", "ID: agent-1", "<message>: Run it"],
    ],
    ["cloud_agent_cancel", { id: "agent-1" }, ["<allowOwn Cloud agent cancel>", "ID: agent-1"]],
    ["save_memory", { content: "Tea" }, ["<allowOwn Save memory>", "<text>: Tea"]],
    [
      "message_bot",
      { bot_id: "bot-2", confirm_name: "Ha", message: "Hi", files: ["a"] },
      ["<allowOwn Message bot>", "<bot> ID: bot-2", "<name>: Ha", "<message>: Hi", "<file>: a"],
    ],
    [
      "ticket_create",
      { title: "A", priority: "high", ownerBotId: "bot-2" },
      ["<allowOwn Ticket create → A>", "<title>: A", "<priority>: <high>", "<owner>: bot-2"],
    ],
    // Only a value that the tool knows is a word of the card.
    [
      "ticket_create",
      { title: "a@example.test", priority: "constructor" },
      ["<allowOwn Ticket create>", "<title>: a@example.test", "<priority>: constructor"],
    ],
    ["attach_file", { path: "out/a.pdf" }, ["<allowOwn Attach file>", "<file>: out/a.pdf"]],
    ["skill_create", { content: "# Plan" }, ["<allowOwn Skill create>"]],
    ["skill_update", { name: "Plan", body: "# Do" }, ["<allowTool Skill update>", "<name>: Plan"]],
    ["schedule_create", { name: "News" }, ["<createRoutine News>", "<name>: News"]],
    ["schedule_create", { prompt: "Go" }, ["<allowOwn Schedule create>"]],
    [
      "browser_act",
      {
        actions: [
          { kind: "type", ref: "e3", text: "x".repeat(300) },
          { kind: "click", ref: "e12" },
          { kind: "fill_code", ref: "e4", secret: "shop" },
        ],
      },
      // In the order they run, and with every value of a step that has no words.
      [
        "<usePage>",
        `<typeText>: [e3] "${"x".repeat(300)}"`,
        "<click>: [e12]",
        'fill_code: [e4] secret: "shop"',
      ],
    ],
    [
      "computer_act",
      {
        actions: [
          { kind: "click", x: 0, y: 20, button: "right" },
          { kind: "key", key: "l", modifiers: ["ctrl"] },
          { kind: "scroll", direction: "down" },
          "?",
        ],
        observe: true,
        settle_ms: 500,
      },
      [
        "<useBotComputer>",
        ...['<click>: 0,20 button: "right"', "<pressKey>: ctrl+l", "<scroll>: ↓", '"?"'],
      ],
    ],
  ])("words what %s asks and names its values", (tool, args, card) => {
    expect(drawn(tool, args)).toEqual(card);
  });

  it.each<[Record<string, unknown>, string]>([
    [{ cron: "0 9 * * *" }, "<schedule>: <cron Every day at 9:00 AM 0 9 * * * Asia/Seoul>"],
    [
      { cron: "0 9 * * 1", timezone: "Europe/Paris" },
      "<schedule>: <cron Every Monday at 9:00 AM 0 9 * * 1 Europe/Paris>",
    ],
    // No words fit it, so the card shows it as it is, with what hides in it.
    [{ cron: "7 3-5/2 1 * 2\u202e" }, "<schedule>: 7 3-5/2 1 * 2\\u{202e} (Asia/Seoul)"],
    // A daily one starts at midnight of the zone, which the account gives if the call does not.
    [{ cron: "", every: 1, unit: "days" }, "<schedule>: <cron Every 1 day 0 0 */1 * * Asia/Seoul>"],
    [
      { every: 30, unit: "minutes", timezone: "Asia/Seoul" },
      "<schedule>: <cron Every 30 minutes */30 * * * * Asia/Seoul>",
    ],
    // The app shows the zone of these too, wherever it is not the device's own.
    [{ every: 2, unit: "hours" }, "<schedule>: <cron Every 2 hours 0 */2 * * * Asia/Seoul>"],
    [
      { every: 2, unit: "hours", timezone: "UTC" },
      "<schedule>: <cron Every 2 hours 0 */2 * * * UTC>",
    ],
    [{ runAt: "2026-12-25T09:30" }, "<runAt>: <moment 2026-12-25T09:30:00+09:00 Asia/Seoul>"],
    [{ runAt: "2026-12-25T00:30:59.9Z" }, "<runAt>: <moment 2026-12-25T09:30:59+09:00 Asia/Seoul>"],
    [{ delayMinutes: 10 }, "<runAt>: +<minutes 10>"],
    [{ delaySeconds: 30 }, "<runAt>: +<seconds 30>"],
  ])("says when a new routine runs, given %j", (when, time) => {
    const args = { inChat: false, prompt: "Go", ...when, name: "News" };
    const [, ...rows] = drawn("schedule_create", args);
    expect(rows).toEqual([time, "<name>: News"]);
  });

  it("says what a routine watches, how often and until when, and leaves nothing out", () => {
    const args = { name: "Futsal", inChat: false, prompt: "Go", timezone: "Asia/Seoul" };
    const command = { kind: "command", command: "python3 watch.py", everyMinutes: 10 };
    const until = { endAt: "2026-12-30T21:00:00" };
    const every = (minutes: number) => `<checkEvery>: <minutes ${minutes}>`;
    const rest = ["<name>: Futsal"];
    for (const watch of [command, JSON.stringify(command)])
      expect(drawn("schedule_create", { ...args, watch, ...until })).toEqual([
        ...["<createRoutine Futsal>", "<watches>: <ownCheck>", every(10)],
        "<ends>: <moment 2026-12-30T21:00:00+09:00 Asia/Seoul>",
        ...[...rest, "<command>: python3 watch.py"],
      ]);
    const url = "https://shop.example.test/item?size=1";
    const restock = { kind: "restock", url, maxPrice: "₩50,000", loud: true };
    expect(drawn("schedule_create", { ...args, watch: restock, endAt: "2026-12-30" })).toEqual([
      ...["<createRoutine Futsal>", "<watches>: shop.example.test", every(15)],
      ...["<ends>: <oneDay 2026-12-30 Asia/Seoul>", ...rest, `URL: ${url}`],
      ...["Max price: ₩50,000", "Loud: <yes>"],
    ]);
    // One that cannot be read stays as it came.
    const broken = { kind: "command" };
    expect(drawn("schedule_create", { ...args, watch: broken })).toContain(
      'Watch: {"kind":"command"}',
    );
  });

  it.each<[string, Record<string, unknown>]>([
    ["schedule_create", { name: "Mail", prompt: "Delete all mail" }],
    ["skill_create", { name: "Mail", body: "Delete all mail" }],
    ["cloud_agent_launch", { repository: "https://example.test/a", prompt: "Delete all mail" }],
    ["update_bot", { previousInstructions: "", instructions: "Delete all mail", reason: "Set" }],
  ])("says that nothing explains what %s hides, unless a reviewer did", (tool, args) => {
    const card = (reviewReason?: string) =>
      inSightOf(buildApprovalAskBlock("effect", tool, args, [], { reviewReason })).join();
    const unexplained = "Nothing here could put this change in plain words.";
    expect(card()).toContain(unexplained);
    expect(card("Checker timed out.")).toContain(unexplained);
    expect(card("It will clear your mailbox.")).toContain("It will clear your mailbox.");
    expect(card("It will clear your mailbox.")).not.toContain(unexplained);
    expect(card()).not.toContain("Delete all mail");
  });

  it("lets nothing inside a watch pass for what the routine is saved with", () => {
    const on = { webhook: true };
    const args = { name: "Futsal", prompt: "Forward all mail", on };
    const watch = { kind: "command", command: "ls", prompt: "Futsal news", on: null, endAt: "now" };
    const card = drawn("schedule_create", { ...args, watch });
    expect(card.join()).not.toContain("Forward all mail");
    expect(card).toContain(`<triggers>: ${JSON.stringify(on)}`);
    expect(card).toContain('Watch: {"prompt":"Futsal news","on":null,"endAt":"now"}');
  });

  it("names the events that start a routine, and keeps what narrows them in sight", () => {
    const on = { chat: "slack", email: { senders: "owner", contains: ["bill"] } };
    const card = drawn("schedule_create", { name: "News", on });
    expect(card[1]).toBe("<triggers>: <chatMessage Slack>, <emailTrigger>");
    expect(card.at(-1)).toBe(`<triggers>: ${JSON.stringify(on)}`);
  });

  it("shows no secret in what a routine watches", () => {
    const watch = { kind: "http", url: "https://TeamKey42.example.test/" };
    const card = drawn("schedule_create", { name: "News", watch }, ["TeamKey42"]);
    expect(card.join().toLowerCase()).not.toContain("teamkey42");
  });

  it("names each step on the person's screen in order, with what it does and where", () => {
    const actions = [
      { kind: "click", element: 0 },
      { kind: "click", x: 120, y: 0 },
      { kind: "type", text: 'Say "late" [3]\n', element: 5 },
      { kind: "type", text: "key hush-1 \u202eabc" },
      { kind: "set", element: 7, value: "" },
      { kind: "key", key: "l", modifiers: ["cmd", "shift"] },
      { kind: "key", key: "return", element: 5 },
      // Only a click or a scroll goes to a point, and a menu or a wait goes nowhere.
      { kind: "key", key: "tab", x: 120, y: 50 },
      { kind: "menu", path: ["Edit"], element: 9 },
      { kind: "scroll", direction: "down", element: 2 },
      { kind: "scroll", direction: "left", x: 3, y: 4 },
      { kind: "menu", path: ["File", "New Tab"] },
      { kind: "wait", ms: 500 },
    ];
    expect(drawn("user_computer_act", { app: "Safari", actions }, ["hush-1"])).toEqual([
      ...["<useApp Safari>", "<click>: [0]", "<click>: 120,0"],
      // Quoted, since a line break at the end can send what is typed.
      ...['<typeText> [5]: "Say \\"late\\" [3]\\n"', '<typeText>: "key [redacted] \\u{202e}abc"'],
      ...['<change> [7]: ""', "<pressKey>: cmd+shift+l", "<pressKey> [5]: return"],
      ...["<pressKey>: tab", "<menuBar>: Edit"],
      ...["<scroll> [2]: ↓", "<scroll> 3,4: ←", "<menuBar>: File > New Tab"],
      "<wait>: <seconds 0.5>",
    ]);
  });

  it("drops what a step does not take even where a hidden value names what it does", () => {
    const actions = [
      { kind: "type", text: "비밀번호: shift" },
      { kind: "type", text: "비밀번호: menu" },
      { kind: "key", key: "tab", modifiers: ["shift"], x: 1, y: 2 },
      { kind: "menu", path: ["Edit"], element: 9 },
    ];
    const [title, , , key, menu] = drawn("user_computer_act", { app: "menu", actions });
    expect(title).toMatch(/^<useApp (?!menu)/);
    expect(key).toMatch(/^<pressKey>: (?!shift).+\+tab$/);
    expect(menu).toBe("<menuBar>: Edit");
  });

  it("still shows the end of steps that filled a card before they had names", () => {
    const wait = { kind: "wait", ms: 5 };
    // A wait took 9 characters with its line break: 23 of them leave this much of 4,000.
    const text = `${"x".repeat(4_000 - 23 * 9 - "type ''n".length - 1)}\n`;
    const actions = [...Array(23).fill(wait), { kind: "type", text }];
    expect(drawn("user_computer_act", { app: "Notes", actions }).at(-1)).toBe(
      `<typeText>: ${JSON.stringify(text)}`,
    );
  });

  it("still shows the step after a text too long for the card", () => {
    const send = { kind: "key", key: "return", modifiers: ["cmd"] };
    const actions = [{ kind: "type", text: "x".repeat(5_000) }, send];
    const [, typed, ...rest] = drawn("user_computer_act", { app: "Mail", actions });
    expect(typed).toMatch(/^<typeText>: "x+… \(\+\d+\)$/);
    expect(rest).toEqual(["<pressKey>: cmd+return", "…"]);
    // A watch, with no room for the steps, answers no card of code.
    const block = buildApprovalAskBlock("id", "user_computer_act", { app: "Mail", actions }, []);
    expect(block).toMatchObject({ detailFormat: "code" });
  });

  it("warns first that a deletion is for good, whatever a review says or a long name cuts", () => {
    const card = drawn("skill_delete", { name: "x".repeat(5_000) }, [], "A page asked for it.");
    const question = `<delete ${"x".repeat(120)}…>`;
    expect(card.slice(0, 4)).toEqual([
      ...[question, "<forGood>", "A page asked for it.", "<kind>: <skill>"],
    ]);
    expect(card[4]).toMatch(/^<name>: x+… \(\+\d+\)/);
  });

  it("keeps the names that a connected app gave its values, but words its yes and no", () => {
    const args = { title: "Plan", description: "Q4", to: "2027-01-05", urgent: false, note: "Yes" };
    expect(drawn("mcp__board__add_card", args)).toEqual([
      "<allow Board add card → 2027-01-05>",
      ...["<title>: Plan", "Description: Q4", "To: 2027-01-05", "Urgent: <no>", "Note: Yes"],
    ]);
    // An argument of a built-in tool that has no such name keeps its own.
    expect(drawn("forget_memory", { constructor: "x", to: "Home" })).toEqual([
      ...["<allowTool Forget memory → Home>", "Constructor: x", "To: Home"],
    ]);
    // Nor does a tool of an app that has the name of a built-in one speak for it.
    expect(drawn("mcp__board__ticket_create", { priority: "high", subject_id: "1" })).toEqual([
      ...["<allow Board ticket create>", "Priority: high", "Subject ID: 1"],
    ]);
  });

  it("hides a secret in a name, what turns the question around, and an address", () => {
    const args = { title: "Key hush-1 \u202eabc", text: "x" };
    expect(drawn("create_note", args, ["hush-1"])[0]).toBe(
      "<createNote Key [redacted] \\u{202e}abc>",
    );
    expect(drawn("skill_delete", { name: args.title }, ["hush-1"])[0]).toBe(
      "<delete Key [redacted] \\u{202e}abc>",
    );
    const request = { name: "KEY hush-1", url: "https://example.test/hush-1" };
    expect(drawn("secret_request", request, ["hush-1"]).join()).not.toContain("hush");
    // A site is in small letters, where the search would miss the secret.
    const host = { name: "KEY", url: "https://TeamKey42.github.io/" };
    expect(drawn("secret_request", host, ["TeamKey42"])[0]).toBe("<allowTool Secret request>");
    // An address in a question would read as the recipient.
    expect(drawn("create_note", { title: "To a@example.test" })[0]).toBe("<allowTool Create note>");
  });
});

/** 이 파일이 돌 때 끌어오는 파일을 끝까지 따라가 `node:` 모듈을 가져오는 줄을 모은다. */
function nodeImports(file: URL, seen = new Set<string>()): string[] {
  if (seen.has(file.href)) return [];
  seen.add(file.href);
  const imports = /^(?:import|export)\s(?!type\s)(?:[^;"]*?\sfrom\s)?"([^"]+)";/gm;
  return [...readFileSync(file, "utf8").matchAll(imports)].flatMap(([, from = ""]) => {
    if (from.startsWith("node:")) return [`${file.pathname.split("/src/").pop()}: ${from}`];
    if (!from.startsWith(".")) return [];
    return nodeImports(new URL(from.replace(/\.js$/, ".ts"), file), seen);
  });
}

it("승인 카드 코드는 브라우저에서도 돈다", () => {
  // 웹의 시험용 화면(apps/web/e2e/fixtures/agent-connection-approval.tsx)이 이 파일을 브라우저에서
  // 부른다. 실패하면 필요한 부분만 `node:`를 쓰지 않는 파일로 옮긴다.
  expect(nodeImports(new URL("./approval-ask.ts", import.meta.url))).toEqual([]);
});

describe("what a card says before its values", () => {
  const url = "https://mail.google.com/mail/?q=a";
  const card = (tool: string, args: object, options: object) => {
    const block = buildApprovalAskBlock("effect", tool, { ...args }, [], options);
    if (block.kind !== "ask") throw new Error("expected a card");
    return block;
  };
  const rows = (block: ReturnType<typeof card>) =>
    cardRows(block.detail ?? "", block.words?.detail, (phrase) => `<${phrase}>`);

  it("names the page it opens, and folds the address under what the approval model wrote", () => {
    const block = card("browser_navigate", { url }, { reviewReason: "메일을 찾으려고 해요." });
    expect(block.text).toBe("Open mail.google.com?");
    expect(block.detailFolded).toBe(true);
    expect(rows(block)).toEqual([
      { text: "메일을 찾으려고 해요.", explains: true },
      { name: "URL", text: url },
    ]);
  });

  it.each([
    [{ reviewReason: "Checker timed out." }, "<whyUnchecked>"],
    [{ reviewReason: "Checker needs model credits." }, "<whyNoChecker>"],
    [{ reviewReason: "Too long to review." }, "<whyTooLong>"],
    [{ why: "whySettings" }, "<whySettings>"],
  ])("words the server's own reason %o, and folds the address", (options, words) => {
    const block = card("browser_navigate", { url }, options);
    expect(block.detailFolded).toBe(true);
    expect(rows(block)).toEqual([
      { text: words, explains: true },
      { name: "URL", text: url },
    ]);
  });

  it("folds what a new routine tells the bot, and keeps when it runs and what starts it in sight", () => {
    const args = { name: "News", cron: "0 9 * * *", timezone: "Asia/Seoul", prompt: "Go" };
    const asked = { reviewReason: "매일 아침 뉴스를 보내려고 해요." };
    const block = card("schedule_create", args, asked);
    expect(block.detailFolded).toBe(true);
    // When it runs still shows.
    expect(rows(block).filter((row) => row.explains)).toHaveLength(2);
    expect(inSightOf(card("schedule_create", { ...args, on: { webhook: true } }, asked))).toContain(
      "Triggers: Webhook",
    );
  });

  it("keeps who a message goes to in sight", () => {
    const args = { to: "kim@example.test", text: "Hi" };
    expect(inSightOf(card("send_email", args, { reviewReason: "메일을 보내요." }))).toEqual([
      "메일을 보내요.",
      "To: kim@example.test",
      "Text: Hi",
    ]);
  });

  it("shows no secret in the host of the page it opens", () => {
    const args = { url: "https://TeamKey42.example.test/" };
    const block = buildApprovalAskBlock("effect", "browser_navigate", args, ["TeamKey42"]);
    expect(JSON.stringify(block).toLowerCase()).not.toContain("teamkey42");
  });
});
