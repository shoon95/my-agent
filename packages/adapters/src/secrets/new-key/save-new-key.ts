import type { BrowserActResult, BrowserSnapshotResult } from "@rakazo/adapter-kit";
import type { BotSecretDestination } from "@rakazo/contracts";
import { cardTitleText, pollUntil, retry, say } from "@rakazo/core";
import { getLogger } from "@rakazo/logging";
import { z } from "zod";
import type { FleetCardSummary } from "../../approvals/approval-ask.js";
import { redactBrowserResult } from "../../browser/browser-tools.js";
import type { RunContext } from "../../runs/assembly/run-context.js";
import { addRunSecrets } from "../../runs/assembly/run-context.js";
import type { ToolHandlers } from "../../runs/tools/run-tool-gate.js";
import { screenBlocked } from "../../runs/tools/run-tools-computer.js";
import {
  botSecretToolView,
  findBotSecret,
  findCommandVariableConflict,
  HIDDEN_ITEM,
  resolveRequestSecretDestination,
  storeBotSecret,
} from "../bot-secrets.js";
import { passwordRedactionForms } from "../vault/vault-redaction.js";
import { SAVE_NEW_KEY } from "./new-key.tool-definition.js";
import { pageKey, setKeyPage } from "./new-key-lock.js";
import type { NewKeyPage } from "./new-key-page.js";
import { keyButton, keysOn, newKeyPage, newKeys, sameKeyPage } from "./new-key-page.js";

const Input = z.object({
  ref: z.string().trim().min(1).max(200),
  permissions: z.string().trim().min(1).max(500),
  starts_with: z.string().trim().min(2).max(40).optional(),
});
const StoredPage = z.object({
  origin: z.string(),
  mark: z.string(),
  button: z.string(),
  selected: z.array(z.string()),
});

/**
 * 누른 뒤 12초는 읽고, 화면이 아직 불러오는 중이면 16초까지 읽는다. 키가 늦게 그려지거나 ID가 먼저 보일 수 있고,
 * 도우미는 전에 답을 받은 주소로 다시 보낸 요청을 기다리지 않으므로, 하나를 찾아도 끝까지 본다.
 */
const LATE_READS = { intervalMs: 700, timeoutMs: 16_000 };
const READ_AT_LEAST_MS = 12_000;
/** 도우미는 10초 넘게 답이 없는 요청을 기다리지 않고 다 불러왔다고 한다. 다 읽은 화면 사이가 이만큼 벌어지면 믿지 않는다. */
const LOADING_GIVES_UP_MS = 10_000;
const LEAVE_MS = 20_000;

const NOT_READY =
  "This page can't be used: it must be an HTTPS page whose settings all fit in one browser_snapshot, and the button's name must say that it creates or shows a key. Open the site's page for creating a key, choose its name and permissions, take a browser_snapshot, then pass the ref of the button that creates or reveals the key.";
const NOT_PRESSED =
  "The page changed since it was read, so nothing was pressed. Take a browser_snapshot, check the permissions and call save_new_key again.";
const NOT_FOUND =
  "The button was pressed, but no single new key could be read, so nothing was saved. The page was closed without showing it to you. A key may exist on the site: tell the user, delete the unused key there, and use request_secret instead of trying again.";
const NOT_SAVED =
  "The site made the key, but it could not be saved, and the page was closed. Tell the user and delete the unused key on the site before making another.";

function destinationOf(args: Record<string, unknown>) {
  const { destination, error } = resolveRequestSecretDestination(args);
  if (!destination) return { error: error ?? "save_new_key needs credential." };
  const { type } = destination.auth;
  if (type === "login" || type === "card" || type === "contact")
    return { error: "save_new_key saves an API key: use auth bearer, header, basic or command." };
  return { destination };
}

async function nameTaken(ctx: RunContext, destination: BotSecretDestination) {
  const conflict = await findCommandVariableConflict(ctx.deps.prisma, ctx.run, destination);
  if (conflict) return `${conflict} is already exported as the same variable. Choose another name.`;
  const found = await findBotSecret(ctx.deps.prisma, ctx.run, destination.name);
  if (!found) return undefined;
  return "hidden" in found
    ? HIDDEN_ITEM
    : "A credential with this name is already saved. Use it, or choose another name.";
}

function summaryOf(
  page: NewKeyPage,
  destination: BotSecretDestination,
  permissions: string,
): FleetCardSummary {
  return {
    onceOnly: true,
    title: say("newKey", new URL(page.origin).host, cardTitleText(destination.name)),
    lines: [
      destination.origin
        ? say("keySentTo", new URL(destination.origin).host)
        : say("keyForCommands"),
      say("keyButton", page.button),
      say("keyPermissions", permissions),
      ...(page.selected.length ? [say("keySelected", page.selected.join(", "))] : []),
    ],
  };
}

/** 승인 카드에 쓸 화면을 읽어 요청에 담는다. 아무것도 누르지 않는다. */
export async function prepareNewKey(
  ctx: RunContext,
  args: Record<string, unknown>,
): Promise<{ args: Record<string, unknown>; summary: FleetCardSummary } | { error: string }> {
  const input = Input.safeParse(args);
  if (!input.success) return { error: "save_new_key needs ref, credential and permissions." };
  const target = destinationOf(args);
  if (!target.destination) return { error: target.error };
  const taken = await nameTaken(ctx, target.destination);
  if (taken) return { error: taken };
  const blocked = await screenBlocked(ctx, true);
  if (blocked) return { error: blocked };
  let seen: BrowserSnapshotResult;
  try {
    const computer = await ctx.computer.get("tool", SAVE_NEW_KEY);
    seen = await ctx.providers.browser.snapshot(
      computer,
      { signal: ctx.context.signal },
      ctx.context,
    );
  } catch {
    ctx.context.signal.throwIfAborted();
    return { error: NOT_READY };
  }
  const button = keyButton(seen, input.data.ref);
  const read = button && newKeyPage(seen, button);
  if (!read) return { error: NOT_READY };
  // 화면 글자는 요청과 함께 저장되므로 이 실행이 숨기는 값을 먼저 가린다.
  const page = redactBrowserResult(read, [...ctx.secrets]) as NewKeyPage;
  return {
    args: { ...input.data, credential: target.destination, page },
    summary: summaryOf(page, target.destination, input.data.permissions),
  };
}

/**
 * 키가 보일 수 있는 화면에서 떠난다. 멈춘 실행에서도 떠나야 하므로 실행의 신호를 쓰지 않는다.
 * 끝내 못 떠나면 봇이 다른 화면을 열 때까지 이 컴퓨터의 화면 도구가 막혀 있다.
 */
async function leaveKeyPage(
  ctx: RunContext,
  computer: Awaited<ReturnType<RunContext["computer"]["get"]>>,
  origin: string,
  shown: ReadonlySet<string>,
) {
  const leave = async () => {
    const signal = AbortSignal.timeout(LEAVE_MS);
    const page = await ctx.providers.browser.navigate(
      computer,
      { url: `${origin}/`, signal },
      { ...ctx.context, signal },
    );
    if (page.error || page.fallback) throw new Error("The page did not open");
    if ([...keysOn(page)].some((key) => shown.has(key))) throw new Error("The key is still shown");
    return page;
  };
  try {
    const left = await retry(leave, { attempts: 2, delayMs: 0, retryable: () => true });
    await setKeyPage(ctx, null);
    ctx.state.pageUrl = left.url;
    ctx.state.pageUrlUncertain = false;
  } catch (error) {
    getLogger().warn("could not leave the page showing a new key", {
      errorName: error instanceof Error ? error.name : typeof error,
    });
  }
}

export const newKeyTools: ToolHandlers = {
  async [SAVE_NEW_KEY](ctx, call) {
    const { deps, run, context } = ctx;
    const input = Input.safeParse(call.args);
    const approved = StoredPage.safeParse(call.args.page);
    const target = destinationOf(call.args);
    if (!input.success || !approved.success) return call.finish({ error: NOT_READY });
    if (!target.destination) return call.finish({ error: target.error });
    const { destination } = target;
    const blocked = (await screenBlocked(ctx)) ?? (await nameTaken(ctx, destination));
    if (blocked) return call.finish({ error: blocked });
    const { browser } = ctx.providers;
    const computer = await ctx.computer.get("tool", call.name);
    ctx.computer.checkpoint.markDirty();

    // 카드를 본 뒤 화면이 바뀌었으면 누르지 않는다.
    let before: BrowserSnapshotResult | undefined;
    try {
      before = await browser.snapshot(computer, { signal: context.signal }, context);
    } catch {
      context.signal.throwIfAborted();
    }
    const button = before && keyButton(before, input.data.ref);
    const read = before && button && newKeyPage(before, button);
    const now = read && (redactBrowserResult(read, [...ctx.secrets]) as NewKeyPage);
    if (!before || !button || !now || !sameKeyPage(now, approved.data))
      return call.finish({ error: NOT_PRESSED });

    const known = keysOn(before);
    const found = new Set<string>();
    let pressed = true;
    let readToEnd = false;
    // 누르기 전에 잠가, 누른 직후 서버가 멈춰도 다음 실행이 키를 보지 못한다.
    await setKeyPage(ctx, pageKey(before.url));
    let settledAt = Date.now();
    let stalled = false;
    try {
      const result = await browser.act(
        computer,
        { actions: [{ kind: "click", ref: button.ref }], signal: context.signal },
        context,
      );
      pressed = result.ok || result.uncertain !== false || result.completed > 0;
      let page: BrowserActResult | BrowserSnapshotResult = result;
      const started = Date.now();
      let fresh = true;
      let lastReadOk = false;
      const look = async () => {
        if (!fresh) page = await browser.snapshot(computer, { signal: context.signal }, context);
        fresh = false;
        // 도우미는 못 읽은 화면을 예외가 아니라 오류가 담긴 결과로 돌려주기도 한다.
        lastReadOk = !page.error && !page.fallback && !page.loading;
        if (lastReadOk) {
          stalled ||= Date.now() - settledAt >= LOADING_GIVES_UP_MS;
          settledAt = Date.now();
        }
        // 다른 사이트로 옮겨 갔으면 거기 보이는 값은 이 사이트의 키가 아니다.
        if (URL.parse(page.url)?.origin === now.origin)
          for (const key of newKeys(known, page, input.data.starts_with)) found.add(key);
        return lastReadOk && Date.now() - started >= READ_AT_LEAST_MS;
      };
      if (pressed)
        await pollUntil(look, {
          ...LATE_READS,
          signal: context.signal,
          onTimeout: () => undefined,
        });
      readToEnd = lastReadOk && !stalled;
    } catch {
      // 오류에는 화면 글자가 담길 수 있어 기록하지도 넘기지도 않는다.
    } finally {
      for (const key of found) addRunSecrets(ctx, passwordRedactionForms(key));
      if (pressed) await leaveKeyPage(ctx, computer, now.origin, found);
      else await setKeyPage(ctx, null);
    }
    if (!pressed) return call.finish({ error: NOT_PRESSED });
    const [key] = found;
    // 끝까지 읽지 못했으면 찾은 값이 키가 아니라 먼저 나온 ID일 수 있다.
    if (!readToEnd || !key || found.size > 1) return call.finish({ error: NOT_FOUND });
    try {
      await storeBotSecret({
        prisma: deps.prisma,
        secretStore: deps.secretStore,
        scope: run,
        createOnly: true,
        destination,
        plaintext: key,
      });
    } catch (error) {
      getLogger().warn("a new key could not be saved", {
        errorName: error instanceof Error ? error.name : typeof error,
      });
      return call.finish({ error: NOT_SAVED });
    }
    return call.finish({ saved: true, ...botSecretToolView(destination) });
  },
};
