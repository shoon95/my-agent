import type { IncomingMessage } from "node:http";
import { request } from "node:http";
import { posix } from "node:path";
import type { AdapterContext, ComputerRef } from "@rakazo/adapter-kit";
import { deadlineSignal, redactSecrets } from "@rakazo/core";
import { isMainBot } from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import { z } from "zod";
import { resolveBotWorkspacePath } from "../../computers/screens/computer-support.js";
import {
  MAIL_ATTACHMENT_READ_FILE,
  MAIL_ATTACHMENT_READERS,
  MAIL_ATTACHMENTS_FOLDER,
  MAIL_ATTACHMENTS_REFUSED,
  MAIL_ATTACHMENTS_UNREACHABLE,
  OPEN_MAIL_ATTACHMENT_ARGS_ERROR,
  openMailAttachmentArgs,
} from "../../tools/open-mail-attachment.tool-definition.js";
import type { RunRecords } from "../assembly/run-assembly-records.js";
import type { RunComputerUseState, RunContext } from "../assembly/run-context.js";
import type { ExecutorDeps } from "../executor/executor-deps.js";
import type { ToolCall } from "./run-tool-gate.js";

/** The service checks the run, waits 20 seconds for the phone and gives the mail server 38. */
const OPEN_TIMEOUT_MS = 75_000;
const REMOVE_TIMEOUT_MS = 10_000;
const MAX_BYTES = 25 * 1024 * 1024;

type AskedRun = { trigger: string; userId: string };
type AskedRecords = Pick<
  RunRecords,
  "bot" | "thread" | "conversationThread" | "messagingChannelRun" | "nonOwnerChatRun"
>;

/** 주인이 혼자 쓰는 공간에서 자기 봇과 나누는 1:1 대화. 개인 비서도 실행을 같은 기준으로 다시 확인한다. */
export function privateAssistantReachable(
  deps: Pick<ExecutorDeps, "personalAssistantSocket">,
  run: AskedRun,
  records: AskedRecords,
): boolean {
  const { bot, thread, conversationThread, messagingChannelRun, nonOwnerChatRun } = records;
  return (
    Boolean(deps.personalAssistantSocket) &&
    bot.userId === run.userId &&
    thread.space?.memberships.length === 1 &&
    run.trigger === "user" &&
    !nonOwnerChatRun &&
    !messagingChannelRun &&
    !conversationThread.groupId &&
    !thread.externalConversationId &&
    !thread.memberBotId &&
    !thread.sideChatOfMessageId
  );
}

/** The owner's own chat with their main bot. The service checks the run against the same bot. */
export async function mailAttachmentsOffered(
  deps: Pick<ExecutorDeps, "personalAssistantSocket" | "prisma">,
  run: AskedRun,
  records: AskedRecords,
): Promise<boolean> {
  return (
    privateAssistantReachable(deps, run, records) &&
    (await isMainBot(deps.prisma, run.userId, records.bot))
  );
}

/**
 * Puts one attachment of the user's mail on the bot's computer for the rest of this attempt, and
 * stores the file nowhere else. What the bot reads of it stays in the chat's tool records. What it
 * writes outside the folder, as when asked to keep it, stays like any file of its own.
 */
export async function openMailAttachment(ctx: RunContext, call: ToolCall) {
  const input = openMailAttachmentArgs.safeParse(call.args);
  if (!input.success) return call.finish({ error: OPEN_MAIL_ATTACHMENT_ARGS_ERROR });
  const { deps, run, runId, context } = ctx;
  const file = await fetchMailAttachment(
    deps.personalAssistantSocket!,
    { account: run.userId, run: runId, file: input.data.id },
    context.signal,
  );
  if ("error" in file) return call.finish(file);
  const computer = await ctx.computer.get("tool", call.name);
  const { computerUse } = ctx.state;
  const inWorkspace = (path: string) =>
    resolveBotWorkspacePath(ctx.computer.mode, ctx.bot.id, path);
  const folder = `${MAIL_ATTACHMENTS_FOLDER}/${ctx.attempt.id}`;
  const first = !computerUse.mailAttachments;
  computerUse.mailAttachments = inWorkspace(folder);
  // The name comes from the sender, so only its extension reaches the path.
  const extension = /\.[a-z]{2,4}$/i.exec(file.name)?.[0].toLowerCase() ?? "";
  const path = `${folder}/${input.data.id.replace(/\W/g, "")}${extension}`;
  await deps.sandbox.writeFile(
    computer,
    { path: inWorkspace(path), content: file.content },
    context,
  );
  if (first) await removeLeftFolders(ctx, computer, inWorkspace(MAIL_ATTACHMENTS_FOLDER));
  return call.finish({
    name: redactSecrets(file.name, ctx.secrets),
    receivedKST: file.receivedKST,
    bytes: file.content.byteLength,
    path,
    howToRead: MAIL_ATTACHMENT_READERS[extension] ?? MAIL_ATTACHMENT_READ_FILE,
  });
}

/**
 * What an attempt opened stays behind when its worker stops before removing it, and outlives a
 * deleted chat. The attempt that holds a run now keeps its files, even from a worker that lost the
 * run and opens one late.
 */
async function removeLeftFolders(ctx: RunContext, computer: ComputerRef, parent: string) {
  const { deps, context } = ctx;
  const listed = await deps.sandbox.listFiles(computer, parent, context);
  const names = listed.map(({ path }) => posix.basename(path));
  const left = new Set(names.filter((name) => /^c[a-z0-9]{24}$/.test(name)));
  left.delete(ctx.attempt.id);
  const running = await deps.prisma.attempt.findMany({
    where: { id: { in: [...left] }, run: { status: "running" } },
    select: { id: true, fence: true, run: { select: { leaseFence: true } } },
  });
  for (const { id, fence, run } of running) if (fence === run.leaseFence) left.delete(id);
  for (const id of left) await remove(deps, computer, leftFolderRemoval(parent, id), context);
}

/** Never through a link in place of the parent, which may show folders of the user or another bot. */
export const leftFolderRemoval = (parent: string, id: string) => [
  ...["find", parent],
  ...`-mindepth 1 -maxdepth 1 -type d -name ${id} -exec rm -rf -- {} +`.split(" "),
];

/** Removes what an attempt opened, however the attempt ended. */
export async function removeMailAttachments(
  deps: Pick<ExecutorDeps, "sandbox">,
  { mailAttachments, screenRelease }: RunComputerUseState,
): Promise<void> {
  if (!mailAttachments || !screenRelease) return;
  const { computer, context } = screenRelease;
  // Stopping a run aborts its signal, but not this.
  const signal = deadlineSignal(REMOVE_TIMEOUT_MS);
  await bestEffort(
    "remove opened mail attachments",
    remove(deps, computer, ["rm", "-rf", "--", mailAttachments], { ...context, signal }),
  );
}

async function remove(
  { sandbox }: Pick<ExecutorDeps, "sandbox">,
  computer: ComputerRef,
  argv: string[],
  context: AdapterContext,
) {
  const command = { argv, timeoutMs: REMOVE_TIMEOUT_MS };
  for await (const event of sandbox.execute(computer, command, context)) {
    if (event.type === "exit" && event.code !== 0)
      throw new Error("Mail attachments were not removed");
  }
}

/** One request to the private assistant service on this host, with its whole answer. */
export async function askPrivateAssistant(
  socketPath: string,
  path: string,
  body: object,
  signal: AbortSignal,
) {
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    request({ socketPath, method: "POST", path, signal, agent: false }, resolve)
      .on("error", reject)
      .end(JSON.stringify(body));
  });
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new RangeError("Answer over the limit");
    chunks.push(chunk);
  }
  return { status: response.statusCode, headers: response.headers, content: Buffer.concat(chunks) };
}

type MailAttachment = { name: string; receivedKST: string; content: Uint8Array };

async function fetchMailAttachment(
  socketPath: string,
  body: { account: string; run: string; file: string },
  runSignal: AbortSignal,
): Promise<MailAttachment | { error: string }> {
  try {
    const signal = deadlineSignal(OPEN_TIMEOUT_MS, runSignal);
    const answer = await askPrivateAssistant(socketPath, "/file", body, signal);
    const { status, headers, content } = answer;
    // The service's own words for the user, such as a phone that did not answer.
    if (status === 422)
      return {
        error: z.object({ problem: z.string() }).parse(JSON.parse(String(content))).problem,
      };
    if (status === 403) return { error: MAIL_ATTACHMENTS_REFUSED };
    if (status !== 200) return { error: MAIL_ATTACHMENTS_UNREACHABLE };
    return {
      name: decodeURIComponent(String(headers["x-file-name"])),
      receivedKST: String(headers["x-received-kst"]),
      content,
    };
  } catch (error) {
    runSignal.throwIfAborted();
    const { code, name } = error as NodeJS.ErrnoException;
    getLogger().warn("run.mail_attachment_unavailable", { "error.name": code ?? name });
    return { error: MAIL_ATTACHMENTS_UNREACHABLE };
  }
}
