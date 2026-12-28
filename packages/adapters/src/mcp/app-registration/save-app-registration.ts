import type {
  BrowserActStep,
  BrowserSnapshotNode,
  BrowserSnapshotResult,
  ComputerRef,
} from "@rakazo/adapter-kit";
import { say } from "@rakazo/core";
import { getLogger } from "@rakazo/logging";
import { z } from "zod";
import type { FleetCardSummary } from "../../approvals/approval-ask.js";
import type { RunContext } from "../../runs/assembly/run-context.js";
import type { ToolHandlers } from "../../runs/tools/run-tool-gate.js";
import { screenBlocked } from "../../runs/tools/run-tools-computer.js";
import { keyButton, keysOn } from "../../secrets/new-key/new-key-page.js";
import { pressAndRead } from "../../secrets/new-key/press-and-read.js";
import { SAVE_APP_REGISTRATION } from "./app-registration.tool-definition.js";
import { GOOGLE_CONSOLE, GOOGLE_SERVICES, saveAppRegistration } from "./app-registrations.js";

const Input = z.object({
  ref: z.string().trim().min(1).max(200),
  agreement_ref: z.string().trim().min(1).max(200).optional(),
});
/** 승인 카드가 보여 주고, 누르기 직전에 다시 견줄 화면. */
const Shown = z.object({ button: z.string(), agreement: z.string().optional() });
type Shown = z.infer<typeof Shown>;

/** 앱을 만들거나 비밀 값을 더하는 단추의 이름 전체. 지우거나 바꾸는 단추는 맞지 않는다. */
const BUTTON =
  /^(?:create|continue|add secret|create client|만들기|계속|계속하기|보안 비밀 추가|비밀번호 추가|클라이언트 만들기)$/i;
const CLIENT_ID = /^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/;
const CLIENT_SECRET = /^GOCSPX-[A-Za-z0-9_-]{20,}$/;
/** 구글은 기능을 켜고 앱을 만드는 데 오래 걸린다. 두 값이 다 나오면 그 전에 멈춘다. */
const LATE_READS = { atLeastMs: 3_500, timeoutMs: 90_000 };
const TRUNCATED = /^\[controls: showing /m;

const NOT_READY =
  "This page can't be used: open the Google Cloud page connect_app gives, enter the name and the redirect URI, take a browser_snapshot, then pass the ref of the button that creates the client and of the unticked agreement checkbox.";
const NOT_PRESSED =
  "The page changed since it was read, so nothing was pressed. Take a browser_snapshot and call save_app_registration again.";
const NOT_FOUND =
  "The button was pressed, but the client's ID and secret could not both be read, so nothing was saved, and the page was closed. The client may exist: open https://console.cloud.google.com/auth/clients, open the client that has the redirect URI, and call save_app_registration with its add-secret button. If that fails too, call connect_app with setup_form true.";
const NOT_SAVED =
  "Google made the client, but it could not be saved, and the page was closed. Tell the user, and try again later with the client's add-secret button.";

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** 칸이 많아 잘린 화면이면, 필요한 칸을 찾아 더 읽는다. */
async function readControls(
  ctx: RunContext,
  computer: ComputerRef,
  redirectUri: string,
): Promise<{ page: BrowserSnapshotResult; elements: BrowserSnapshotNode[] }> {
  const { browser } = ctx.providers;
  const { signal } = ctx.context;
  const page = await browser.snapshot(computer, { signal }, ctx.context);
  const elements = [...(page.elements ?? [])];
  if (TRUNCATED.test(page.tree ?? ""))
    for (const query of [
      redirectUri,
      "create continue 만들기 계속 추가",
      "policy agree 정책 동의",
    ]) {
      const more = await browser.snapshot(computer, { query, signal }, ctx.context);
      if (more.url === page.url) elements.push(...(more.elements ?? []));
    }
  return { page, elements };
}

/** 누를 단추와 동의 칸. 구글의 앱 등록 화면이 아니거나 돌아올 주소가 다르면 없다. */
function registrationOn(
  { page, elements }: { page: BrowserSnapshotResult; elements: BrowserSnapshotNode[] },
  input: z.infer<typeof Input>,
  redirectUri: string,
): Shown | undefined {
  const url = URL.parse(page.url);
  if (url?.origin !== GOOGLE_CONSOLE || !url.pathname.startsWith("/auth/")) return undefined;
  if (!elements.some((item) => item.value?.trim() === redirectUri)) return undefined;
  const button = oneLine(keyButton({ url: page.url, elements }, input.ref)?.name ?? "");
  if (!BUTTON.test(button)) return undefined;
  if (!input.agreement_ref) return { button };
  const box = elements.find(
    (item) => item.ref === input.agreement_ref && item.role === "checkbox" && item.name.trim(),
  );
  // 이미 켜져 있으면 다시 눌러 끄게 된다.
  if (!box || box.value === "checked") return undefined;
  return { button, agreement: oneLine(box.name) };
}

function summaryOf({ button, agreement }: Shown): FleetCardSummary {
  return {
    onceOnly: true,
    title: say("registerApp", "Google"),
    lines: [
      say("registeredFor", GOOGLE_SERVICES),
      ...(agreement ? [say("agreeTo", agreement)] : []),
      say("keyButton", button),
    ],
  };
}

/** 승인 카드에 쓸 화면을 읽어 요청에 담는다. 아무것도 누르지 않는다. */
export async function prepareAppRegistration(
  ctx: RunContext,
  args: Record<string, unknown>,
): Promise<{ args: Record<string, unknown>; summary: FleetCardSummary } | { error: string }> {
  const input = Input.safeParse(args);
  const redirectUri = ctx.deps.mcpOAuthRedirectUri;
  if (!input.success || !redirectUri) return { error: NOT_READY };
  const blocked = await screenBlocked(ctx, true);
  if (blocked) return { error: blocked };
  let page: Shown | undefined;
  try {
    const computer = await ctx.computer.get("tool", SAVE_APP_REGISTRATION);
    page = registrationOn(await readControls(ctx, computer, redirectUri), input.data, redirectUri);
  } catch {
    ctx.context.signal.throwIfAborted();
  }
  if (!page) return { error: NOT_READY };
  return { args: { ...input.data, page }, summary: summaryOf(page) };
}

export const appRegistrationTools: ToolHandlers = {
  async [SAVE_APP_REGISTRATION](ctx, call) {
    const { deps, run, context } = ctx;
    const input = Input.safeParse(call.args);
    const approved = Shown.safeParse(call.args.page);
    const redirectUri = deps.mcpOAuthRedirectUri;
    if (!input.success || !approved.success || !redirectUri)
      return call.finish({ error: NOT_READY });
    const blocked = await screenBlocked(ctx);
    if (blocked) return call.finish({ error: blocked });
    const computer = await ctx.computer.get("tool", call.name);
    ctx.computer.checkpoint.markDirty();

    // 카드를 본 뒤 화면이 바뀌었으면 동의도 누르기도 하지 않는다.
    let before: Awaited<ReturnType<typeof readControls>> | undefined;
    try {
      before = await readControls(ctx, computer, redirectUri);
    } catch {
      context.signal.throwIfAborted();
    }
    const now = before && registrationOn(before, input.data, redirectUri);
    if (
      !before ||
      now?.button !== approved.data.button ||
      now.agreement !== approved.data.agreement
    )
      return call.finish({ error: NOT_PRESSED });

    const known = keysOn({ ...before.page, elements: before.elements });
    const knownIds = [...known].filter((value) => CLIENT_ID.test(value));
    const { ref, agreement_ref } = input.data;
    const actions: BrowserActStep[] = [agreement_ref, ref].flatMap((item) =>
      item ? [{ kind: "click", ref: item }] : [],
    );
    const pick = (found: ReadonlySet<string>) => {
      const secrets = [...found].filter((value) => CLIENT_SECRET.test(value));
      const made = [...found].filter((value) => CLIENT_ID.test(value));
      // 있던 앱에 비밀 값만 더했으면 앱 번호는 누르기 전부터 보였다.
      const ids = made.length ? made : knownIds;
      return { secrets, ids };
    };
    const { pressed, found } = await pressAndRead(
      ctx,
      computer,
      { url: before.page.url, origin: GOOGLE_CONSOLE },
      {
        actions,
        find: (page) =>
          [...keysOn(page)].filter(
            (value) => !known.has(value) && (CLIENT_ID.test(value) || CLIENT_SECRET.test(value)),
          ),
        enough: (values) => {
          const { secrets, ids } = pick(values);
          return secrets.length > 0 && ids.length > 0;
        },
        ...LATE_READS,
      },
    );
    if (!pressed) return call.finish({ error: NOT_PRESSED });
    const { secrets, ids } = pick(found);
    const [clientId] = ids;
    const [clientSecret] = secrets;
    if (!clientId || !clientSecret || ids.length > 1 || secrets.length > 1)
      return call.finish({ error: NOT_FOUND });
    try {
      await saveAppRegistration(deps, run, { clientId, clientSecret });
    } catch (error) {
      getLogger().warn("an app registration could not be saved", {
        errorName: error instanceof Error ? error.name : typeof error,
      });
      return call.finish({ error: NOT_SAVED });
    }
    return call.finish({
      saved: true,
      services: GOOGLE_SERVICES,
      next: "Call connect_app for the app the user wants. They only sign in; the same registration covers the other services.",
    });
  },
};
