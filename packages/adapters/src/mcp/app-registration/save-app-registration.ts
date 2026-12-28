import { createHash } from "node:crypto";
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
import {
  appRegistrationId,
  GOOGLE_CONSOLE,
  GOOGLE_SERVICES,
  saveAppRegistration,
} from "./app-registrations.js";

const Input = z.object({
  ref: z.string().trim().min(1).max(200),
  agreement_ref: z.string().trim().min(1).max(200).optional(),
});
/** 승인 카드가 보여 주고, 누르기 직전에 다시 견줄 화면. */
const Shown = z.object({
  button: z.string(),
  agreement: z.string().optional(),
  /** 주소와 화면의 모든 칸을 견줄 값. 프로젝트나 돌아올 주소가 바뀌면 달라진다. */
  mark: z.string(),
  /** 화면에서 이미 켜져 있는 칸. */
  selected: z.array(z.string()),
  /** 바꾸게 되는, 전에 저장한 등록의 번호. */
  replaces: z.string().nullable(),
});
type Shown = z.infer<typeof Shown>;

/** 앱을 만들거나 비밀 값을 더하는 단추의 이름 전체. 지우거나 바꾸는 단추는 맞지 않는다. */
const BUTTON =
  /^(?:create|continue|add secret|create client|만들기|계속|계속하기|보안 비밀 추가|비밀번호 추가|클라이언트 만들기)$/i;
/** 있던 앱에 비밀 값만 더하는 단추. */
const ADDS_SECRET = /^(?:add secret|보안 비밀 추가|비밀번호 추가)$/i;
/** 약관에 동의하는 칸. */
const AGREEMENT = /agree|accept|consent|policy|terms|동의|정책|약관/i;
const CLIENT_ID = /^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/;
const CLIENT_SECRET = /^GOCSPX-[A-Za-z0-9_-]{20,}$/;
const GOOGLE_VALUE = new RegExp(`${CLIENT_ID.source}|${CLIENT_SECRET.source}`);
/** 도우미는 물은 말이 가장 많이 맞는 칸만 주므로 하나씩 묻는다. */
const QUERIES = [
  ..."add secret,create,continue,만들기,계속,추가".split(","),
  ..."agree,accept,consent,policy,terms,동의,정책,약관".split(","),
];
/** 구글은 기능을 켜고 앱을 만드는 데 오래 걸린다. 두 값이 다 나오면 그 전에 멈춘다. */
const LATE_READS = { atLeastMs: 3_500, timeoutMs: 90_000 };
/** 다른 사이트의 주소와 이미 켜진 칸을 찾는 말. 답이 잘리면 다 봤다고 할 수 없어 쓰지 않는다. */
const MUST_SEE_ALL = ["http", "checked"];
const CUT_ANSWER = /^\[controls matching .*: showing /m;
/** 켜진 칸의 이름을 모두 합친 한도. 동의 문구와 합쳐도 카드의 한도 4,000자 안이다. */
const MAX_CARD_TEXT = 1_500;
/** 도우미는 칸 이름을 200자까지만 준다. 여기에 닿은 이름은 뒤가 잘렸을 수 있다. */
const CUT_NAME = 200;
const TRUNCATED = /^\[controls: showing /m;

const NOT_READY =
  "This page can't be used: open the Google Cloud page connect_app gives, enter the name and the redirect URI, take a browser_snapshot, then pass the ref of the button that creates the client and of the unticked agreement checkbox.";
const NOT_PRESSED =
  "The page changed since it was read, so the button was not pressed. Take a browser_snapshot, untick the agreement if it is ticked, and call save_app_registration again.";
const NOT_FOUND =
  "The button was pressed, but the client's ID and secret could not both be read, so nothing was saved, and the page was closed. The client may exist: open https://console.cloud.google.com/auth/clients, open the client that has the redirect URI, and call save_app_registration with its add-secret button. If that fails too, call connect_app with setup_form true.";
const NOT_SAVED =
  "Google made the client, but it could not be saved, and the page was closed. Tell the user, and try again later with the client's add-secret button.";

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** 칸이 많아 잘린 화면이면, 필요한 칸을 찾아 더 읽는다. */
async function readControls(
  ctx: RunContext,
  computer: ComputerRef,
): Promise<{ page: BrowserSnapshotResult; elements: BrowserSnapshotNode[] }> {
  const { browser } = ctx.providers;
  const { signal } = ctx.context;
  const page = await browser.snapshot(computer, { signal }, ctx.context);
  const elements = new Map((page.elements ?? []).map((item) => [item.ref, item]));
  if (TRUNCATED.test(page.tree ?? ""))
    for (const query of [...MUST_SEE_ALL, ...QUERIES]) {
      const more = await browser.snapshot(computer, { query, signal }, ctx.context);
      // 도우미는 못 찾은 것과 못 읽은 것을 모두 빈 목록으로 준다.
      if (more.error || more.fallback || more.url !== page.url)
        throw new Error("The page could not be searched");
      if (MUST_SEE_ALL.includes(query) && CUT_ANSWER.test(more.tree ?? ""))
        throw new Error("The page has too many controls");
      for (const item of more.elements ?? []) elements.set(item.ref, item);
    }
  return { page, elements: [...elements.values()] };
}

/** 누를 단추와 동의 칸. 구글의 앱 등록 화면이 아니거나 돌아올 주소가 다르면 없다. */
function registrationOn(
  { page, elements }: { page: BrowserSnapshotResult; elements: BrowserSnapshotNode[] },
  input: z.infer<typeof Input>,
  redirectUri: string,
): Omit<Shown, "replaces"> | undefined {
  const url = URL.parse(page.url);
  if (url?.origin !== GOOGLE_CONSOLE || !url.pathname.startsWith("/auth/")) return undefined;
  if (!elements.some((item) => item.value?.trim() === redirectUri)) return undefined;
  // 다른 사이트로도 로그인 결과를 보내는 등록은 하지 않는다.
  const home = new URL(redirectUri).origin;
  if (
    elements.some((item) => {
      const typed = URL.parse(item.value?.trim() ?? "");
      return /^https?:$/.test(typed?.protocol ?? "") && typed?.origin !== home;
    })
  )
    return undefined;
  const button = oneLine(keyButton({ url: page.url, elements }, input.ref)?.name ?? "");
  if (!BUTTON.test(button)) return undefined;
  const mark = createHash("sha256")
    .update(
      JSON.stringify([
        url.href,
        // 있던 앱에 비밀 값을 더할 때 짝지을 앱 번호는 본문에만 나온다.
        [...keysOn({ ...page, elements }, CLIENT_ID)].sort(),
        elements.map(({ role, name, value, options }) => [
          role,
          name,
          value,
          options?.filter((option) => option.selected).map((option) => option.label),
        ]),
      ]),
    )
    .digest("hex");
  // 카드에 보이지 않는 동의 칸이 있으면 누르지 않는다.
  const others = elements.filter((item) => item.role === "checkbox" && AGREEMENT.test(item.name));
  if (others.some((item) => item.ref !== input.agreement_ref)) return undefined;
  const ticked = elements.filter((item) => item.value === "checked");
  const selected = ticked.map((item) => oneLine(item.name));
  // 카드에 다 보일 수 없는 선택은 승인받을 수 없다.
  if (ticked.some((item) => item.name.length >= CUT_NAME)) return undefined;
  if (selected.includes("") || selected.join(", ").length > MAX_CARD_TEXT) return undefined;
  if (!input.agreement_ref) return { button, mark, selected };
  const box = elements.find(
    (item) => item.ref === input.agreement_ref && item.role === "checkbox" && item.name.trim(),
  );
  // 이미 켜져 있으면 다시 눌러 끄게 된다.
  if (!box || box.value === "checked" || box.name.length >= CUT_NAME) return undefined;
  return { button, agreement: oneLine(box.name), mark, selected };
}

function summaryOf({ button, agreement, selected, replaces }: Shown): FleetCardSummary {
  return {
    onceOnly: true,
    title: say("registerApp", "Google"),
    lines: [
      say("registeredFor", GOOGLE_SERVICES),
      ...(replaces ? [say("replacesRegistration")] : []),
      ...(agreement ? [say("agreeTo", agreement)] : []),
      say("keyButton", button),
      ...(selected.length ? [say("keySelected", selected.join(", "))] : []),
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
    const seen = await readControls(ctx, computer);
    const read = registrationOn(seen, input.data, redirectUri);
    if (read)
      page = { ...read, replaces: await appRegistrationId(ctx.deps.prisma, ctx.run.userId) };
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
      before = await readControls(ctx, computer);
    } catch {
      context.signal.throwIfAborted();
    }
    const now = before && registrationOn(before, input.data, redirectUri);
    if (
      !before ||
      now?.mark !== approved.data.mark ||
      now.button !== approved.data.button ||
      now.agreement !== approved.data.agreement ||
      approved.data.replaces !== (await appRegistrationId(deps.prisma, run.userId))
    )
      return call.finish({ error: NOT_PRESSED });

    const known = keysOn({ ...before.page, elements: before.elements }, GOOGLE_VALUE);
    const knownIds = [...known].filter((value) => CLIENT_ID.test(value));
    const { ref, agreement_ref } = input.data;
    const actions: BrowserActStep[] = [agreement_ref, ref].flatMap((item) =>
      item ? [{ kind: "click", ref: item }] : [],
    );
    const pick = (found: ReadonlySet<string>) => {
      const secrets = [...found].filter((value) => CLIENT_SECRET.test(value));
      const made = [...found].filter((value) => CLIENT_ID.test(value));
      // 있던 앱에 비밀 값만 더했으면 앱 번호는 누르기 전부터 보였다.
      const ids = !made.length && ADDS_SECRET.test(now.button) ? knownIds : made;
      return { secrets, ids };
    };
    const { pressed, found } = await pressAndRead(
      ctx,
      computer,
      { url: before.page.url, origin: GOOGLE_CONSOLE },
      {
        actions,
        find: (page) => [...keysOn(page, GOOGLE_VALUE)].filter((value) => !known.has(value)),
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
      await saveAppRegistration(deps, run, { clientId, clientSecret }, approved.data.replaces);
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
