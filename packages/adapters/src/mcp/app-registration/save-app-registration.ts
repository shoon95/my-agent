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
import { chosenOn, keyButton, pageText } from "../../secrets/new-key/new-key-page.js";
import { pressAndRead } from "../../secrets/new-key/press-and-read.js";
import { SAVE_APP_REGISTRATION } from "./app-registration.tool-definition.js";
import {
  appRegistrationId,
  GOOGLE_REGISTRATION_URL,
  saveAppRegistration,
} from "./app-registrations.js";
import { showsClient } from "./labelled-client.js";
import type { RegistrationTarget } from "./registration-target.js";
import { registrationTarget } from "./registration-target.js";
import { mayAskServer } from "./server-known.js";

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
/** 있던 비밀 값을 보여 주기만 하는 단추의 이름 전체. */
const REVEALS =
  /^(?:show|reveal|view|보기|표시|표시하기|表示|显示|顯示)(?:\s+(?:the\s+)?(?:client\s+)?secret)?$/i;
/** 다른 서비스에서 앱을 만들거나 비밀 값을 보여 주는 단추. */
const ANY_BUTTON =
  /\b(?:create|register|generate|issue|add|new|show|reveal|view|continue|next|save|submit|done)\b|만들기|생성|등록|발급|추가|보기|표시|계속|다음|저장|완료|作成|登録|生成|発行|追加|表示|続行|次へ|保存|创建|注册|添加|显示|继续|下一步|建立|註冊|新增|顯示|繼續|儲存/i;
/**
 * 앱을 만드는 단추나 화면 제목의 이름 전체. 일부만 맞으면 "Add allowed client ID"처럼 있던 설정을 바꾸는
 * 단추도 맞는다. 있던 앱을 붙이는 뜻일 수 있는 "추가"는 새 앱일 때만 맞는다.
 */
const NEW_APP = new RegExp(
  [
    String.raw`(?:create|register|generate|(?:add\s+(?:an?\s+)?)?new)\s+(?:(?:an?|new|your|my|oauth(?:\s*2(?:\.0)?)?|developer|web|connected|client)\s+)*(?:app|application|client(?:\s+id)?|integration)`,
    String.raw`(?:새\s*)?(?:oauth\s*)?(?:앱|애플리케이션|클라이언트)\s*(?:만들기|생성|생성하기|등록|등록하기)`,
    String.raw`새\s*(?:oauth\s*)?(?:앱|애플리케이션|클라이언트)(?:\s*추가)?`,
    "(?:新しい|新規)?(?:oauth)?(?:アプリ|アプリケーション|クライアント)(?:を|の)?(?:新規)?(?:作成|登録)(?:する)?",
    "(?:创建|注册|新建|建立|註冊)(?:新的?)?(?:oauth)?(?:应用|应用程序|客户端|應用|應用程式|用戶端)",
  ]
    .map((name) => `^${name}$`)
    .join("|"),
  "i",
);
/** 제목이 앱을 만드는 화면에서, 앱 등록을 마치는 단추의 이름 전체. 다른 이름은 그 화면의 다른 설정일 수 있다. */
const FINISHES_APP =
  /^(?:create|register|save|submit|continue|next|done|(?:save|create)\s+(?:and|&)\s+continue|만들기|생성|생성하기|등록|등록하기|저장|저장하기|계속|계속하기|다음|완료|作成|作成する|登録|登録する|保存|保存する|続行|次へ|创建|注册|继续|下一步|建立|註冊|儲存|繼續)$/i;
/** 이미 있는 앱의 화면에서 비밀 값을 만드는 단추. */
const MAKES_SECRET = /^(?:generate|issue|생성|발급)(?:하기)?$/i;
/** 이미 적힌 값을 보내는 단추. 외부 로그인 같은 다른 설정을 바꿀 수 있다. */
const SENDS_FORM =
  /\b(?:save|submit|continue|next|done|update|apply)\b|저장|제출|계속|다음|완료|적용|保存|送信|続行|次へ|完了|提交|继续|下一步|儲存|繼續/i;
/** 있던 앱의 비밀 값을 보여 주거나 더하는 단추인지. 앱 번호는 누르기 전에 보이던 것을 쓴다. */
const givesSecret = (button: string) =>
  (ADDS_SECRET.test(button) || MAKES_SECRET.test(button)) && !SENDS_FORM.test(button);
/** 있던 것을 없애거나 바꾸거나, 널리 공개하거나, 돈이 들거나, 계정과 사람을 다루는 단추. */
const UNSAFE_BUTTON =
  /\b(?:delete|remove|revoke|disable|deactivate|destroy|cancel|rotate|regenerate|refresh|renew|reset|replace|publish|distribute|review|pay|payment|buy|purchase|subscribe|upgrade|billing|order|ssh|gpg|passkeys?|password|security|recovery|members?|users?|invite|webhooks?|domains?|public)\b|삭제|제거|폐기|해지|취소|비활성|재생성|재발급|갱신|교체|초기화|게시|배포|심사|검토|결제|구매|구독|업그레이드|주문|공개\s*키|보안\s*키|패스\s*키|비밀번호|복구|멤버|구성원|사용자|초대|웹훅|도메인|削除|再生成|再発行|更新|公開|支払|購入|删除|重新|重置|发布|支付|购买|刪除|重設|發布|付款|購買/i;
/** 로그인 결과를 받지 않는 것이 분명해, 다른 사이트의 주소를 적어도 되는 칸. */
const OTHER_SITE_FIELD =
  /^(?!.*(?:redirect|callback|reply|return|리디렉션|리다이렉|콜백)).*(?:home\s*page|website|privacy|terms|support|documentation|logo|icon|홈\s*페이지|웹\s*사이트|개인\s*정보|약관|로고|아이콘)/i;
const URLS = /https?:[^\s,;"'<>|]+/gi;
/** 도우미가 칸의 값을 자르는 길이. */
const CUT_VALUE = 2_000;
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
  "This page can't be used. Pass server as connect_app gave it, open the page on that service's own site where the app is created or its client secret is shown, fill it in without any other site's redirect URI, take a browser_snapshot, and make sure the page isn't cut short and is one of these: the button's own name says it creates an app or client; the page is titled as the one that creates an app, has the redirect URI filled in, and the button's whole name is a plain one such as Create, Save or Continue; or the page shows both the app's client ID and its client secret label and the button shows or adds the secret; then pass the ref of the button that creates the app or shows the secret, and of the unticked agreement checkbox if there is one.";
const NOT_PRESSED =
  "The page changed since it was read, so the button was not pressed. Take a browser_snapshot, untick the agreement if it is ticked, and call save_app_registration again.";
const NOT_FOUND =
  "The button was pressed, but the client's ID and secret could not both be read, so nothing was saved, and the page was closed. The client may exist: open https://console.cloud.google.com/auth/clients, open the client that has the redirect URI, and call save_app_registration with its add-secret button. If that fails too, finish it the other way connect_app gave.";
const NOT_FOUND_THERE =
  "The button was pressed, but the app's client ID and secret could not both be read, so nothing was saved, and the page was closed. The app may exist now: don't create it again. Open the service's list of apps, open the page of this app that has a button showing its client secret, and call save_app_registration with that button. If that fails too, finish it the other way connect_app gave.";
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

/**
 * 다른 서비스의 앱 화면에서 누를 단추인지. 계정이나 결제, 외부 로그인 설정 같은 화면의 "추가"나 "저장"은
 * 누르지 않는다. 봇이 칸에 적은 것과 다른 화면으로 가는 링크는 앱을 만드는 화면이라는 근거가 되지 않는다.
 */
function isAppButton(page: BrowserSnapshotResult, button: string, redirectUri: string): boolean {
  if (NEW_APP.test(button)) return true;
  if (givesSecret(button)) return showsClient(page);
  if (!FINISHES_APP.test(button)) return false;
  const elements = page.elements ?? [];
  const controls = new Set(
    elements.flatMap(({ name, value = "" }) => [oneLine(name), oneLine(value)]),
  );
  return (
    elements.some(({ value }) => value?.match(URLS)?.includes(redirectUri)) &&
    pageText(page)
      .split("\n")
      .map(oneLine)
      .some((line) => NEW_APP.test(line) && !controls.has(line))
  );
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
    elements.some(({ name, value = "" }) => {
      if (!target.google && OTHER_SITE_FIELD.test(name)) return false;
      // 한 칸에 주소를 여럿 적기도 한다.
      const typed = value.match(URLS) ?? [];
      return (
        typed.some((item) => URL.parse(item)?.origin !== home) ||
        (typed.length > 0 && value.length >= CUT_VALUE)
      );
    })
  )
    return undefined;
  const button = oneLine(keyButton({ url: page.url, elements }, input.ref)?.name ?? "");
  if (target.google ? !BUTTON.test(button) : !ANY_BUTTON.test(button) || UNSAFE_BUTTON.test(button))
    return undefined;
  if (button.length > MAX_BUTTON_TEXT) return undefined;
  if (!target.google && !isAppButton({ ...page, elements }, button, redirectUri)) return undefined;
  const ticked = elements.filter((item) => item.value === "checked").map((item) => item.name);
  // 만드는 단추면 고른 권한과 공개 범위도 카드에 다 보여야 한다. 보여 주기만 하는 단추는 화면의 선택을 보내지 않는다.
  const chosen =
    target.google || REVEALS.test(button) ? ticked : chosenOn({ ...page, elements })?.selected;
  if (!chosen) return undefined;
  const selected = chosen.map(oneLine);
  const mark = createHash("sha256")
    .update(
      JSON.stringify([
        url.href,
        target.issuer,
        selected,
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
  // 카드에 다 보일 수 없는 선택은 승인받을 수 없다.
  if (chosen.some((name) => name.length >= CUT_NAME)) return undefined;
  // chosenOn은 이름이 없는 칸을 "?"로 준다.
  if (selected.some((name) => !name || name === "?") || selected.join(", ").length > MAX_CARD_TEXT)
    return undefined;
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
  const { server } = input.data;
  if (server !== GOOGLE_REGISTRATION_URL && !(await mayAskServer(ctx, server)))
    return { error: NOT_READY_THERE };
  const target = await registrationTarget(ctx.deps, server, ctx.context.signal);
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
    // 있던 앱에 비밀 값만 더했으면 앱 번호는 누르기 전부터 보였다.
    const ids = () => (made.size || !givesSecret(now.button) ? made : known.ids);
    const { pressed, found: secrets } = await pressAndRead(
      ctx,
      computer,
      { url: before.page.url, origin: new URL(before.page.url).origin },
      {
        actions,
        find: (page) => [...target.read(page).secrets].filter((value) => !known.secrets.has(value)),
        onPage: (page) => {
          for (const value of target.read(page).ids) if (!known.ids.has(value)) made.add(value);
        },
        enough: (found) => found.size > 0 && ids().size > 0,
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
