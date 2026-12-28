import type { BrowserSnapshotResult } from "@rakazo/adapter-kit";
import { z } from "zod";
import { redactBrowserResult } from "../../browser/browser-tools.js";
import type { RunContext } from "../../runs/assembly/run-context.js";
import type { ToolCall } from "../../runs/tools/run-tool-gate.js";
import { screenBlocked } from "../../runs/tools/run-tools-computer.js";
import type { KeyPage, NewKeyPage } from "./new-key-page.js";
import { keyButton, newKeyPage, sameKeyPage } from "./new-key-page.js";
import { pressAndRead } from "./press-and-read.js";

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
const LATE_READS = { atLeastMs: 12_000, timeoutMs: 16_000 };

const NOT_READY =
  "This page can't be used: it must be an HTTPS page whose settings all fit in one browser_snapshot, and the button's name must say that it creates or shows a key. Open the site's page for creating a key, choose its name and permissions, take a browser_snapshot, then pass the ref of the button that creates or reveals the key.";
const notPressed = (tool: string) =>
  `The page changed since it was read, so nothing was pressed. Take a browser_snapshot, check the permissions and call ${tool} again.`;
const NOT_FOUND =
  "The button was pressed, but no single new key could be read, so nothing was saved. The page was closed without showing it to you. A key may exist on the site: tell the user, and delete the unused key there.";

/** 승인 카드에 쓸 화면을 읽는다. 아무것도 누르지 않는다. */
export async function readKeyPage(
  ctx: RunContext,
  tool: string,
  ref: string,
): Promise<{ page: NewKeyPage } | { error: string }> {
  const blocked = await screenBlocked(ctx, true);
  if (blocked) return { error: blocked };
  let seen: BrowserSnapshotResult;
  try {
    const computer = await ctx.computer.get("tool", tool);
    seen = await ctx.providers.browser.snapshot(
      computer,
      { signal: ctx.context.signal },
      ctx.context,
    );
  } catch {
    ctx.context.signal.throwIfAborted();
    return { error: NOT_READY };
  }
  const button = keyButton(seen, ref);
  const read = button && newKeyPage(seen, button);
  if (!read) return { error: NOT_READY };
  // 화면 글자는 요청과 함께 저장되므로 이 실행이 숨기는 값을 먼저 가린다.
  return { page: redactBrowserResult(read, [...ctx.secrets]) as NewKeyPage };
}

/**
 * 승인받은 화면(`args.page`)이 그대로일 때만 단추를 누르고 새 키 하나를 읽는다. 키는 부른 쪽에만 주고,
 * 화면은 봇에게 보이지 않은 채 떠난다. `finder`는 누르기 전 화면을 받아 새 값을 찾는 함수를 주고,
 * `ifNotFound`는 새 키를 읽지 못했을 때 봇이 이어서 할 일이다.
 */
export async function pressKeyButton(
  ctx: RunContext,
  call: ToolCall,
  ref: string,
  ifNotFound: string,
  finder: (before: KeyPage) => (page: KeyPage) => string[],
): Promise<{ key: string } | { error: string }> {
  const { context } = ctx;
  const approved = StoredPage.safeParse(call.args.page);
  if (!approved.success) return { error: NOT_READY };
  const blocked = await screenBlocked(ctx);
  if (blocked) return { error: blocked };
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
  const button = before && keyButton(before, ref);
  const read = before && button && newKeyPage(before, button);
  const now = read && (redactBrowserResult(read, [...ctx.secrets]) as NewKeyPage);
  if (!before || !button || !now || !sameKeyPage(now, approved.data))
    return { error: notPressed(call.name) };

  const { pressed, complete, found } = await pressAndRead(
    ctx,
    computer,
    { url: before.url, origin: now.origin },
    { actions: [{ kind: "click", ref: button.ref }], find: finder(before), ...LATE_READS },
  );
  if (!pressed) return { error: notPressed(call.name) };
  const [key] = found;
  // 끝까지 읽지 못했으면 찾은 값이 키가 아니라 먼저 나온 ID일 수 있다.
  if (!complete || !key || found.size > 1) return { error: `${NOT_FOUND} ${ifNotFound}` };
  return { key };
}
