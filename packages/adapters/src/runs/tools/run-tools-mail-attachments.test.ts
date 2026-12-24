import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import type { RequestListener } from "node:http";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AdapterContext } from "@rakazo/adapter-kit";
import { toolRequiresApproval, toolResultTaintsRun } from "@rakazo/core";
import { afterEach, describe, expect, it } from "vitest";
import { FakeSandboxProvider } from "../../providers/computer/fake/fake-sandbox.js";
import { openMailAttachmentTool } from "../../tools/open-mail-attachment.tool-definition.js";
import type { RunComputerUseState, RunContext } from "../assembly/run-context.js";
import type { ToolCall } from "./run-tool-gate.js";
import { selectBuiltinToolsForRun } from "./run-tool-selection.js";
import {
  leftFolderRemoval,
  mailAttachmentsOffered,
  openMailAttachment,
  removeMailAttachments,
} from "./run-tools-mail-attachments.js";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const tryId = (n: number) => `c${`${n}`.repeat(24)}`;

/** A run whose private assistant answers with `answer`, on a computer that keeps files in memory. */
async function mailRun(answer: RequestListener) {
  const dir = await mkdtemp(path.join(tmpdir(), "mail-"));
  const socket = path.join(dir, "context.sock");
  const asked: unknown[] = [];
  const service = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    asked.push([req.url, JSON.parse(body)]);
    answer(req, res);
  });
  await new Promise<void>((resolve) => service.listen(socket, resolve));
  cleanups.push(async () => {
    service.closeAllConnections();
    service.close();
    await rm(dir, { recursive: true });
  });
  const sandbox = new FakeSandboxProvider();
  const run = new AbortController();
  const context = { signal: run.signal } as AdapterContext;
  const computer = await sandbox.provision({ botId: "bot-1", homePath: "/" }, context);
  // The second attempt holds the run; the first lost it and may not know yet. No other runs.
  const attempts = [1, 2].map((fence) => ({ id: tryId(fence), fence, run: { leaseFence: 2 } }));
  const findMany = async ({ where }: { where: { id: { in: string[] }; run: object } }) =>
    where.run && attempts.filter(({ id }) => where.id.in.includes(id));
  const prisma = { attempt: { findMany } };
  const attempt = (attemptId: string) => {
    const computerUse = { reason: "none" } as RunComputerUseState;
    const ids = { attempt: { id: attemptId }, bot: { id: "bot-1" }, run: { userId: "user-1" } };
    const ctx = {
      ...ids,
      runId: "run-1",
      deps: { prisma, sandbox, personalAssistantSocket: socket },
      secrets: ["hunter2-secret"],
      context,
      state: { computerUse },
      computer: {
        mode: "team",
        get: async () => {
          computerUse.screenRelease = { computer, context, keepWarm: false };
          return computer;
        },
      },
    } as unknown as RunContext;
    const open = (id: string) =>
      openMailAttachment(ctx, {
        name: "open_mail_attachment",
        args: { id },
        finish: async (result: unknown) => result,
      } as unknown as ToolCall) as Promise<Record<string, unknown>>;
    return { computerUse, end: () => removeMailAttachments({ sandbox }, computerUse), open };
  };
  const files = async () => {
    const found: Record<string, string> = {};
    const signal = AbortSignal.timeout(1_000);
    for await (const file of sandbox.exportWorkspace(computer, { signal } as AdapterContext))
      found[file.path] = Buffer.from(file.content).toString();
    return found;
  };
  return { ...attempt(tryId(2)), asked, attempt, computer, context, files, run, sandbox };
}

const fileAnswer =
  (name: string, content: string | Buffer = "content"): RequestListener =>
  (_, res) => {
    res.writeHead(200, {
      "x-file-name": encodeURIComponent(name),
      "x-received-kst": "2026-12-22 09:00:00",
    });
    res.end(content);
  };

describe("open_mail_attachment", () => {
  it("puts the file on the bot's computer until the attempt ends, even a stopped one", async () => {
    const t = await mailRun(fileAnswer("hunter2-secret 계약서.PDF"));
    const folder = "bots/bot-1/.cache/mail-attachments";
    // Only what an attempt named is removed. That one's chat may be gone, and its record with it.
    const mine = { "bots/bot-1/notes.txt": "mine", [`${folder}/letters/a.txt`]: "mine" };
    for (const [path, text] of Object.entries({
      ...mine,
      [`${folder}/${tryId(0)}/old.txt`]: "left",
    }))
      await t.sandbox.writeFile(t.computer, { path, content: Buffer.from(text) }, t.context);

    const opened = await t.open("fc25e039d673");
    expect(t.asked).toEqual([["/file", { account: "user-1", run: "run-1", file: "fc25e039d673" }]]);
    expect(opened).toMatchObject({
      receivedKST: "2026-12-22 09:00:00",
      bytes: 7,
      path: `.cache/mail-attachments/${tryId(2)}/fc25e039d673.pdf`,
      howToRead: expect.stringContaining("pdftotext"),
    });
    expect(opened.name).toMatch(/계약서\.PDF$/);
    expect(opened.name).not.toContain("hunter2");
    await t.open("b2");
    // What the bot makes from it to read it goes where the tool says, and goes with it.
    const page = { path: `bots/bot-1/${opened.path}-1.png`, content: Buffer.from("page 1") };
    await t.sandbox.writeFile(t.computer, page, t.context);
    expect(openMailAttachmentTool.description).toContain("the folder in the returned path");
    expect(opened.howToRead).toContain("with this path as its output prefix too");
    expect(await t.files()).toEqual({
      ...mine,
      [`${folder}/${tryId(2)}/fc25e039d673.pdf`]: "content",
      [`${folder}/${tryId(2)}/fc25e039d673.pdf-1.png`]: "page 1",
      [`${folder}/${tryId(2)}/b2.pdf`]: "content",
    });
    t.run.abort();
    await t.end();
    expect(await t.files()).toEqual(mine);
  });

  it("leaves the files of the attempt that took the run over from a slower one", async () => {
    const t = await mailRun(fileAnswer("a.txt"));
    // The late one was still waiting for the phone and opens its first file after the other.
    const [slow, late] = [t.attempt(tryId(1)), t.attempt(tryId(1))];
    for (const { open } of [slow, t, late]) await open("a1");
    expect(Object.keys(await t.files())).toHaveLength(2);
    for (const { end } of [slow, late]) await end();
    expect(Object.keys(await t.files())).toEqual([expect.stringContaining(`${tryId(2)}/a1.txt`)]);
  });

  it("removes a left folder, but not what a link in place of its parent shows", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "left-"));
    cleanups.push(() => rm(dir, { recursive: true }));
    await mkdir(`${dir}/mine/${tryId(0)}/old`, { recursive: true });
    await symlink(`${dir}/mine`, `${dir}/link`);
    const removeIn = async (parent: string) => {
      const [program, ...args] = leftFolderRemoval(`${dir}/${parent}`, tryId(0));
      execFileSync(program!, args);
      return readdir(`${dir}/mine`);
    };
    expect(await removeIn("link")).toEqual([tryId(0)]);
    expect(await removeIn("mine")).toEqual([]);
  });

  it("keeps the sender's name and the model's id out of the path", async () => {
    const t = await mailRun(fileAnswer("../../.bashrc/x.sh;rm"));
    expect(await t.open("../../a b")).toMatchObject({ path: expect.stringMatching(/\w{25}\/ab$/) });
  });

  it("says why nothing was opened, and starts no computer for it", async () => {
    const problem = "휴대폰에 연결하지 못해 첨부를 열지 못했어요.";
    const answers: Array<[RequestListener, RegExp]> = [
      [(_, res) => res.writeHead(422).end(JSON.stringify({ problem })), new RegExp(problem)],
      [(_, res) => res.writeHead(403).end("{}"), /did not allow/],
      // Such as a core database that did not answer the service: nobody refused anything.
      [(_, res) => res.writeHead(503).end("{}"), /did not answer/],
      [(_, res) => res.destroy(), /did not answer/],
      [fileAnswer("big.pdf", Buffer.alloc(25 * 1024 * 1024 + 1)), /did not answer/],
    ];
    for (const [answer, error] of answers) {
      const t = await mailRun(answer);
      expect(await t.open("a1")).toEqual({ error: expect.stringMatching(error) });
      expect(t.computerUse.screenRelease).toBeUndefined();
      await t.end();
    }
    // Stopping the run ends the wait for the phone.
    const waiting = await mailRun(() => waiting.run.abort());
    await expect(waiting.open("a1")).rejects.toThrow(/abort/i);
  });

  it("is offered only in the owner's own chat with their main bot, on a bot with a computer", async () => {
    let chosen: { id: string } | null = null;
    const prisma = { bot: { findFirst: async () => chosen } };
    const deps = { personalAssistantSocket: "/run/assistant.sock", prisma };
    const chat = {
      externalConversationId: null,
      sideChatOfMessageId: null,
      memberBotId: null,
      space: { memberships: [{ id: "member-1" }] },
    };
    const chief = {
      bot: { id: "chief", name: "Chief", userId: "user-1" },
      thread: chat,
      conversationThread: { groupId: null },
      messagingChannelRun: false,
      nonOwnerChatRun: false,
    };
    type Records = Parameters<typeof mailAttachmentsOffered>[2];
    const offered = (change: object = {}, trigger = "user", from: typeof deps | object = deps) =>
      mailAttachmentsOffered(
        from as unknown as Parameters<typeof mailAttachmentsOffered>[0],
        { trigger, userId: "user-1" },
        { ...chief, ...change } as unknown as Records,
      );
    expect(await offered()).toBe(true);
    expect(await offered({}, "user", { prisma })).toBe(false);
    expect(await offered({}, "routine")).toBe(false);
    for (const change of [
      { bot: { id: "helper", name: "Helper", userId: "user-1" } },
      { bot: { id: "chief", name: "Chief", userId: "user-2" } },
      { conversationThread: { groupId: "group-1" } },
      { thread: { ...chat, externalConversationId: "slack-1" } },
      { thread: { ...chat, sideChatOfMessageId: "message-1" } },
      { thread: { ...chat, memberBotId: "bot-1" } },
      { thread: { ...chat, space: { memberships: [{ id: "member-1" }, { id: "member-2" }] } } },
      { messagingChannelRun: true },
      { nonOwnerChatRun: true },
    ])
      expect(await offered(change), JSON.stringify(change)).toBe(false);
    // The bot the person chose takes the place of the one named Chief.
    chosen = { id: "helper" };
    expect(await offered()).toBe(false);
    expect(await offered({ bot: { id: "helper", name: "Helper", userId: "user-1" } })).toBe(true);

    const names = (options: Partial<Parameters<typeof selectBuiltinToolsForRun>[0]>) =>
      selectBuiltinToolsForRun({
        graphicalToolsAllowed: false,
        groupId: null,
        trigger: "user",
        semanticMemoryEnabled: false,
        messagingChannelRun: false,
        ...options,
      }).map((tool) => tool.name);
    const tool = "open_mail_attachment";
    expect(names({ mailAttachments: true })).toContain(tool);
    expect(names({})).not.toContain(tool);
    expect(names({ mailAttachments: true, computerAvailable: false })).not.toContain(tool);
    // A temporary chat keeps nothing, and an expired request asked again may be anyone's words.
    expect(names({ mailAttachments: true, temporaryChat: true })).not.toContain(tool);
    expect(names({ mailAttachments: true, redoneAction: "shell" })).not.toContain(tool);
    // The same chat changes how often the assistant speaks first, and needs no computer for it.
    const frequency = "set_proactive_frequency";
    expect(names({ mailAttachments: true, computerAvailable: false })).toContain(frequency);
    expect(names({})).not.toContain(frequency);
    expect(names({ mailAttachments: true, redoneAction: "shell" })).not.toContain(frequency);
    expect(toolRequiresApproval(frequency, false)).toBe(false);
    // It asks for no approval itself, and what it brings in is another person's words.
    expect(toolRequiresApproval(tool, false)).toBe(false);
    expect(toolResultTaintsRun(tool)).toBe(true);
  });
});
