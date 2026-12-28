import { cardTitleText, deadlineSignal, say } from "@rakazo/core";
import { getLogger } from "@rakazo/logging";
import { z } from "zod";
import type { FleetCardSummary } from "../../approvals/approval-ask.js";
import type { RunContext } from "../../runs/assembly/run-context.js";
import type { ToolHandlers } from "../../runs/tools/run-tool-gate.js";
import { askPrivateAssistant } from "../../runs/tools/run-tools-mail-attachments.js";
import { CONNECT_MAIL } from "./connect-mail.tool-definition.js";
import { keysOn } from "./new-key-page.js";
import { pressKeyButton, readKeyPage } from "./press-key-button.js";

/** 네이버가 앱 비밀번호를 만드는 사이트. 다른 사이트가 보여 준 값은 메일 서버에 보내지 않는다. */
const PASSWORD_SITE = "https://nid.naver.com";
/** 영문과 숫자가 섞인 10~24자. 개인 비서의 고정 코드(naver-connect.ts)와 같은 모양이다. */
const APP_PASSWORD = /^(?=[A-Za-z]*\d)(?=\d*[A-Za-z])[A-Za-z\d]{10,24}$/;
const STATUS_TIMEOUT_MS = 10_000;
/** 개인 비서가 메일 서버에 로그인해 확인하는 데 38초까지 쓴다. */
const CONNECT_TIMEOUT_MS = 60_000;

const Input = z.object({
  ref: z.string().trim().min(1).max(200),
  mail: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9._-]{2,50}@naver\.com$/),
});
const Status = z.object({
  connected: z.boolean(),
  checks: z.boolean(),
  mail: z.string().nullish(),
});

const BAD_ARGS =
  "connect_mail needs ref and mail, a full address ending in @naver.com. Read the address from the signed-in Naver page.";
const ALREADY =
  "This mail is already connected, so no password is needed. Tell the user it is being checked.";
const ALREADY_WITHOUT_CHECKS =
  "This mail is already connected, so no password is needed. New mail is not checked, because the user turned the assistant's own suggestions off. Tell the user that, and that they can turn them back on in the assistant's settings.";
const ANOTHER_MAIL = (connected: string) =>
  `A different address, ${connected}, is connected, and only one can be. Nothing was changed. Tell the user which address is connected. To use the new one they must first disconnect that one in the assistant's settings, so ask whether they want to switch.`;
const WRONG_SITE = `Open the app password page on ${PASSWORD_SITE} first; connect_mail works only there.`;
const UNAVAILABLE =
  "The user's assistant could not be reached, so nothing was changed. Tell the user you will try again later, and do not ask them to connect it by hand.";
const NOT_FOUND_NEXT =
  "Then try once more. If that fails too, say so; never ask the user to type the password.";
const NOT_CONNECTED =
  "The app password was made, but the mail could not be connected, and the page was closed. Delete the unused app password on the site, check that IMAP is on and the address is right, then try once more. If that fails too, tell the user why; never ask them to type a password.";

const DISCONNECTED =
  "The user disconnected the mail while it was being connected, so it is not connected. Do not connect it again unless they ask. Delete the unused app password on the site and tell the user.";
const UNSURE =
  "The app password was made, but whether the mail was connected is not known yet. Do not delete the app password: it may be in use. Wait a minute and call connect_mail again with a fresh snapshot of the app password page; it says so if this address is connected.";

/** 개인 비서에 묻는다. 비서가 사용자에게 알려 줄 말로 거절하면 `problem`이고, 닿지 못하면 없다. */
async function askMail(
  ctx: RunContext,
  body: Record<string, unknown>,
  timeoutMs: number,
): Promise<{ answer: unknown } | { problem: string } | undefined> {
  try {
    const { status, content } = await askPrivateAssistant(
      ctx.deps.personalAssistantSocket!,
      "/mail",
      { account: ctx.run.userId, run: ctx.run.id, ...body },
      deadlineSignal(timeoutMs, ctx.context.signal),
    );
    const answer: unknown = JSON.parse(String(content));
    if (status === 422) return { problem: z.object({ problem: z.string() }).parse(answer).problem };
    if (status !== 200) throw new Error("The private assistant refused");
    return { answer };
  } catch (error) {
    ctx.context.signal.throwIfAborted();
    const { code, name } = error as NodeJS.ErrnoException;
    getLogger().warn("run.mail_connection_unavailable", { "error.name": code ?? name });
    return undefined;
  }
}

/** 이미 연결돼 있으면 쓰지 않을 비밀번호를 만들지 않는다. */
async function readyToConnect(
  ctx: RunContext,
  mail: string,
): Promise<{ checks: boolean } | { error: string }> {
  const asked = await askMail(ctx, { action: "status" }, STATUS_TIMEOUT_MS);
  const status = Status.safeParse(asked && "answer" in asked ? asked.answer : undefined);
  if (!status.success) return { error: UNAVAILABLE };
  const { connected, checks } = status.data;
  if (connected && status.data.mail && status.data.mail !== mail)
    return { error: ANOTHER_MAIL(status.data.mail) };
  if (connected) return { error: checks ? ALREADY : ALREADY_WITHOUT_CHECKS };
  return { checks };
}

/** 승인 카드에 쓸 화면을 읽어 요청에 담는다. 아무것도 누르지 않는다. */
export async function prepareMailConnection(
  ctx: RunContext,
  args: Record<string, unknown>,
): Promise<{ args: Record<string, unknown>; summary: FleetCardSummary } | { error: string }> {
  const input = Input.safeParse(args);
  if (!input.success) return { error: BAD_ARGS };
  const ready = await readyToConnect(ctx, input.data.mail);
  if ("error" in ready) return ready;
  const read = await readKeyPage(ctx, CONNECT_MAIL, input.data.ref);
  if ("error" in read) return read;
  const { page } = read;
  if (page.origin !== PASSWORD_SITE) return { error: WRONG_SITE };
  // 꺼 둔 자동 확인을 다시 켜는 것은 카드에 적었을 때만 한다.
  const startChecks = !ready.checks;
  return {
    args: { ...input.data, page, startChecks },
    summary: {
      onceOnly: true,
      title: say("connectMail", cardTitleText(input.data.mail)),
      lines: [
        say("mailReads"),
        say("mailPassword", new URL(page.origin).host),
        say("mailChecks"),
        ...(startChecks ? [say("mailTurnsOnChecks")] : []),
        say("keyButton", page.button),
        ...(page.selected.length ? [say("keySelected", page.selected.join(", "))] : []),
      ],
    },
  };
}

export const connectMailTools: ToolHandlers = {
  async [CONNECT_MAIL](ctx, call) {
    const input = Input.safeParse(call.args);
    if (!input.success) return call.finish({ error: BAD_ARGS });
    const { ref, mail } = input.data;
    // 카드를 기다리는 동안 사용자가 연결했거나 자동 확인을 껐을 수 있다.
    const ready = await readyToConnect(ctx, mail);
    if ("error" in ready) return call.finish(ready);
    const startChecks = call.args.startChecks === true;
    const [id] = mail.split("@");
    const made = await pressKeyButton(ctx, call, ref, NOT_FOUND_NEXT, (before) => {
      const known = keysOn(before, APP_PASSWORD);
      // 아이디도 영문과 숫자가 섞여 비밀번호처럼 보일 수 있다.
      return (page) =>
        [...keysOn(page, APP_PASSWORD)].filter(
          (word) => !known.has(word) && word.toLowerCase() !== id,
        );
    });
    if ("error" in made) return call.finish(made);
    const connected = await askMail(
      ctx,
      { action: "connect", mail, password: made.key, startChecks },
      CONNECT_TIMEOUT_MS,
    );
    if (connected && "problem" in connected)
      return call.finish({ error: NOT_CONNECTED, problem: connected.problem });
    // 답을 못 받았어도 저장은 끝났을 수 있다. 쓰는 중일지 모를 비밀번호를 지우라고 하지 않는다.
    const answer = connected ?? (await askMail(ctx, { action: "status" }, STATUS_TIMEOUT_MS));
    const status = Status.safeParse(answer && "answer" in answer ? answer.answer : undefined);
    // 그사이 사용자가 다른 메일을 연결했을 수도 있어 주소까지 같아야 한다.
    if (status.data?.connected && status.data.mail === mail)
      return call.finish({ connected: true, mail, checksNewMail: status.data.checks });
    return call.finish({
      error: connected && status.data?.connected === false ? DISCONNECTED : UNSURE,
    });
  },
};
