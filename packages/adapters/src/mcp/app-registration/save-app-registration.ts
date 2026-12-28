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
import { keyButton } from "../../secrets/new-key/new-key-page.js";
import { pressAndRead } from "../../secrets/new-key/press-and-read.js";
import { SAVE_APP_REGISTRATION } from "./app-registration.tool-definition.js";
import {
  appRegistrationId,
  GOOGLE_REGISTRATION_URL,
  saveAppRegistration,
} from "./app-registrations.js";
import type { RegistrationTarget } from "./registration-target.js";
import { registrationTarget } from "./registration-target.js";

const Input = z.object({
  ref: z.string().trim().min(1).max(200),
  agreement_ref: z.string().trim().min(1).max(200).optional(),
  server: z.string().trim().max(2048).default(GOOGLE_REGISTRATION_URL),
});
type Input = z.infer<typeof Input>;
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
/** 있던 앱에 비밀 값을 더하거나, 있던 비밀 값을 보여 주는 단추. */
const ADDS_SECRET =
  /\b(?:secret|show|reveal|view)\b|시크릿|비밀|보기|표시|シークレット|表示|密钥|显示|密鑰|顯示/i;
/** 다른 서비스에서 앱을 만들거나 비밀 값을 보여 주는 단추. */
const ANY_BUTTON =
  /\b(?:create|register|generate|issue|add|new|show|reveal|view|continue|next|save|submit|done)\b|만들기|생성|등록|발급|추가|보기|표시|계속|다음|저장|완료|作成|登録|生成|発行|追加|表示|続行|次へ|保存|创建|注册|添加|显示|继续|下一步|建立|註冊|新增|顯示|繼續|儲存/i;
/** 있던 것을 없애거나 바꾸거나, 널리 공개하거나, 돈이 드는 단추. */
const UNSAFE_BUTTON =
  /\b(?:delete|remove|revoke|disable|deactivate|destroy|cancel|rotate|regenerate|refresh|renew|reset|replace|publish|distribute|review|pay|payment|buy|purchase|subscribe|upgrade|billing|order)\b|삭제|제거|폐기|해지|취소|비활성|재생성|재발급|갱신|교체|초기화|게시|배포|심사|검토|결제|구매|구독|업그레이드|주문|削除|再生成|再発行|更新|公開|支払|購入|删除|重新|重置|发布|支付|购买|刪除|重設|發布|付款|購買/i;
/** 로그인 결과를 받을 주소를 적는 칸. */
const REDIRECT_FIELD =
  /redirect|callback|리디렉션|리다이렉|콜백|リダイレクト|コールバック|重定向|回调|重新導向|回呼/i;
/** 약관에 동의하는 칸. */
const AGREEMENT = /agree|accept|consent|policy|terms|동의|정책|약관/i;
/** 도우미는 물은 말이 가장 많이 맞는 칸만 주므로 하나씩 묻는다. */
const QUERIES = [
  ..."add secret,create,continue,만들기,계속,추가".split(","),
  ..."register,generate,show,reveal,save,등록,생성,보기,표시,저장,redirect,callback".split(","),
  ..."agree,accept,consent,policy,terms,동의,정책,약관".split(","),
];
/** 구글은 기능을 켜고 앱을 만드는 데 오래 걸린다. 두 값이 다 나오면 그 전에 멈춘다. */
const LATE_READS = { atLeastMs: 3_500, timeoutMs: 90_000 };
/** 다른 서비스는 앱만 만들고 비밀 값은 다른 단추로 보여 주기도 하므로 오래 기다리지 않는다. */
const OTHER_READS = { atLeastMs: 3_500, timeoutMs: 20_000 };
/** 다른 사이트의 주소와 이미 켜진 칸을 찾는 말. 답이 잘리면 다 봤다고 할 수 없어 쓰지 않는다. */
const MUST_SEE_ALL = ["http", "checked"];
const CUT_ANSWER = /^\[controls matching .*: showing /m;
/** 켜진 칸의 이름을 모두 합친 한도. 동의 문구와 합쳐도 카드의 한도 4,000자 안이다. */
const MAX_CARD_TEXT = 1_500;
/** 도우미는 칸 이름을 200자까지만 준다. 여기에 닿은 이름은 뒤가 잘렸을 수 있다. */
const CUT_NAME = 200;
const MAX_BUTTON_TEXT = 60;
const TRUNCATED = /^\[controls: showing /m;

const NOT_READY =
  "This page can't be used: open the Google Cloud page connect_app gives, enter the name and the redirect URI, take a browser_snapshot, then pass the ref of the button that creates the client and of the unticked agreement checkbox.";
const NOT_READY_THERE =
  "This page can't be used. Pass server as connect_app gave it, open the page on that service's own site where the app is created or its client secret is shown, fill it in without any other site's redirect URI, take a browser_snapshot, then pass the ref of the button that creates the app or shows the secret, and of the unticked agreement checkbox if there is one.";
const NOT_PRESSED =
  "The page changed since it was read, so the button was not pressed. Take a browser_snapshot, untick the agreement if it is ticked, and call save_app_registration again.";
const NOT_FOUND =
  "The button was pressed, but the client's ID and secret could not both be read, so nothing was saved, and the page was closed. The client may exist: open https://console.cloud.google.com/auth/clients, open the client that has the redirect URI, and call save_app_registration with its add-secret button. If that fails too, call connect_app with setup_form true.";
const NOT_FOUND_THERE =
  "The button was pressed, but the app's client ID and secret could not both be read, so nothing was saved, and the page was closed. The app may exist now: don't create it again. Open the service's list of apps, open the page of this app that has a button showing its client secret, and call save_app_registration with that button. If that fails too, call connect_app with setup_form true.";
const NOT_SAVED =
  "The client was made, but it could not be saved, and the page was closed. Tell the user, and try again later with the client's add-secret button.";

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

/** 누를 단추와 동의 칸. 그 서비스의 앱 등록 화면이 아니거나 돌아올 주소가 다르면 없다. */
function registrationOn(
  { page, elements }: { page: BrowserSnapshotResult; elements: BrowserSnapshotNode[] },
  input: Input,
  redirectUri: string,
  target: RegistrationTarget,
): Omit<Shown, "replaces"> | undefined {
  const url = URL.parse(page.url);
  if (!url || !target.registersAt(url)) return undefined;
  // 다른 서비스는 비밀 값을 보여 주는 화면에 돌아올 주소가 없을 수 있다.
  if (target.google && !elements.some((item) => item.value?.trim() === redirectUri))
    return undefined;
  // 다른 사이트로도 로그인 결과를 보내는 등록은 하지 않는다.
  const home = new URL(redirectUri).origin;
  if (
    elements.some((item) => {
      if (!target.google && !REDIRECT_FIELD.test(item.name)) return false;
      const typed = URL.parse(item.value?.trim() ?? "");
      return /^https?:$/.test(typed?.protocol ?? "") && typed?.origin !== home;
    })
  )
    return undefined;
  const button = oneLine(keyButton({ url: page.url, elements }, input.ref)?.name ?? "");
  if (target.google ? !BUTTON.test(button) : !ANY_BUTTON.test(button) || UNSAFE_BUTTON.test(button))
    return undefined;
  if (button.length > MAX_BUTTON_TEXT) return undefined;
  const mark = createHash("sha256")
    .update(
      JSON.stringify([
        url.href,
        target.issuer,
        // 있던 앱에 비밀 값을 더할 때 짝지을 앱 번호는 본문에만 나온다.
        [...target.read({ ...page, elements }).ids].sort(),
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

function summaryOf(
  { button, agreement, selected, replaces }: Shown,
  target: RegistrationTarget,
): FleetCardSummary {
  return {
    onceOnly: true,
    title: say("registerApp", target.name),
    lines: [
      say("registeredFor", target.services),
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
  const target = await registrationTarget(ctx.deps, input.data.server, ctx.context.signal);
  if (!target) return { error: NOT_READY_THERE };
  const blocked = await screenBlocked(ctx, true);
  if (blocked) return { error: blocked };
  let page: Shown | undefined;
  try {
    const computer = await ctx.computer.get("tool", SAVE_APP_REGISTRATION);
    const seen = await readControls(ctx, computer);
    const read = registrationOn(seen, input.data, redirectUri, target);
    if (read)
      page = {
        ...read,
        replaces: await appRegistrationId(ctx.deps.prisma, ctx.run.userId, target.kind),
      };
  } catch {
    ctx.context.signal.throwIfAborted();
  }
  if (!page) return { error: target.google ? NOT_READY : NOT_READY_THERE };
  return { args: { ...input.data, page }, summary: summaryOf(page, target) };
}

export const appRegistrationTools: ToolHandlers = {
  async [SAVE_APP_REGISTRATION](ctx, call) {
    const { deps, run, context } = ctx;
    const input = Input.safeParse(call.args);
    const approved = Shown.safeParse(call.args.page);
    const redirectUri = deps.mcpOAuthRedirectUri;
    if (!input.success || !approved.success || !redirectUri)
      return call.finish({ error: NOT_READY });
    const target = await registrationTarget(deps, input.data.server, context.signal);
    if (!target) return call.finish({ error: NOT_READY_THERE });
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
    const now = before && registrationOn(before, input.data, redirectUri, target);
    if (
      !before ||
      now?.mark !== approved.data.mark ||
      now.button !== approved.data.button ||
      now.agreement !== approved.data.agreement ||
      approved.data.replaces !== (await appRegistrationId(deps.prisma, run.userId, target.kind))
    )
      return call.finish({ error: NOT_PRESSED });

    const known = target.read({ ...before.page, elements: before.elements });
    const { ref, agreement_ref } = input.data;
    const actions: BrowserActStep[] = [agreement_ref, ref].flatMap((item) =>
      item ? [{ kind: "click", ref: item }] : [],
    );
    const made = new Set<string>();
    const secrets = new Set<string>();
    // 있던 앱에 비밀 값만 더했으면 앱 번호는 누르기 전부터 보였다.
    const ids = () => (made.size || !ADDS_SECRET.test(now.button) ? made : known.ids);
    const { pressed } = await pressAndRead(
      ctx,
      computer,
      { url: before.page.url, origin: new URL(before.page.url).origin },
      {
        actions,
        find: (page) => {
          const seen = target.read(page);
          const newIds = [...seen.ids].filter((value) => !known.ids.has(value));
          const newSecrets = [...seen.secrets].filter((value) => !known.secrets.has(value));
          for (const value of newIds) made.add(value);
          for (const value of newSecrets) secrets.add(value);
          return newSecrets;
        },
        enough: () => secrets.size > 0 && ids().size > 0,
        ...(target.google ? LATE_READS : OTHER_READS),
      },
    );
    if (!pressed) return call.finish({ error: NOT_PRESSED });
    const [clientId] = ids();
    const [clientSecret] = secrets;
    if (!clientId || !clientSecret || ids().size > 1 || secrets.size > 1)
      return call.finish({ error: target.google ? NOT_FOUND : NOT_FOUND_THERE });
    try {
      await saveAppRegistration(
        deps,
        run,
        { clientId, clientSecret, ...(target.google ? {} : { issuer: target.issuer }) },
        approved.data.replaces,
        target.kind,
      );
    } catch (error) {
      getLogger().warn("an app registration could not be saved", {
        errorName: error instanceof Error ? error.name : typeof error,
      });
      return call.finish({ error: NOT_SAVED });
    }
    return call.finish({
      saved: true,
      services: target.services,
      next: `Call connect_app again for the app the user wants. They only sign in.${target.google ? " The same registration covers the other services." : ""}`,
    });
  },
};
