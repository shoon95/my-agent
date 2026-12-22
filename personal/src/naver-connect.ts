import { setTimeout as sleep } from "node:timers/promises";
import { Problem } from "./domain";
import type { Core } from "./mail-browser";
import type { Browse, Page, PageAction, PageCommand } from "./naver-page";

type Control = Page["elements"][number];
/** 이름이 문자열이면 공백을 뺀 전체가 같아야 하고, 정규식이면 공백을 뺀 이름에 맞춘다. */
type Target = { roles: string[]; name: string | RegExp };
const press = ["button", "link", "tab", "menuitem"];
const tap = (name: string): Target => ({ roles: press, name });
const squash = (text: string) => text.replace(/\s+/g, "");

/**
 * 네이버 화면의 주소와 문구. 공개 안내 글을 보고 적었고 실제 화면으로는 아직 확인하지 못했다.
 * 화면이 다르면 이 표만 고친다. 정규식은 공백을 모두 뺀 글자와 비교한다.
 */
const naver = {
  mail: "https://mail.naver.com/",
  security:
    "https://nid.naver.com/user2/help/myInfoV2?m=viewSecurity&lang=ko_KR",
  // 로그인과 본인 확인
  loginPath: /^\/(?:nidlogin\.|login\/)/,
  signIn: tap("로그인"),
  idField: { roles: ["textbox"], name: /아이디/ },
  passwordField: {
    roles: ["textbox"],
    name: /^(?!.*(?:애플리케이션|앱)).*비밀번호/,
  },
  approval: /(?:휴대폰|휴대전화|네이버앱).{0,30}(?:승인|인증번호)/,
  // 메일: 외부 메일 앱 접근(IMAP)
  imapPath: [tap("환경설정"), tap("POP3/IMAP 설정"), tap("IMAP/SMTP 설정")],
  // POP3 화면에도 "사용함"이 있어서 이 글자가 보일 때만 IMAP 화면으로 본다.
  imapPanel: /IMAP\/SMTP사용/,
  imapOn: { roles: ["radio"], name: "사용함" },
  save: tap("저장"),
  // 보안 설정: 2단계 인증과 앱 비밀번호
  twoFactorOff: tap("2단계 인증 설정"),
  twoFactorManage: tap("2단계 인증 관리"),
  kinds: ["직접 입력", "안드로이드"],
  kindRoles: [...press, "radio", "option", "menuitemradio"],
  customKind: "직접 입력",
  nameField: { roles: ["textbox"], name: /^(?!.*검색)/ },
  appName: "모아 비서",
  create: { roles: ["button", "link"], name: /생성(?:하기)?$/ },
  // 영문과 숫자가 섞인 10~24자. 주소와 메일 주소의 일부는 세지 않는다.
  password:
    /(?<![\w@./=-])(?=[A-Za-z]*\d)(?=\d*[A-Za-z])[A-Za-z\d]{10,24}(?![\w@/=-]|\.\w)/g,
};
const mailOrigin = new URL(naver.mail).origin;
const accountOrigin = new URL(naver.security).origin;

export type HandoffReason =
  "login" | "identity" | "twoFactor" | "copy" | "unknown";
export type Connected =
  | { state: "done" }
  | { state: "issued"; password: string }
  | { state: "handoff"; reason: HandoffReason };
class Handoff extends Error {
  constructor(readonly reason: HandoffReason) {
    super(reason);
  }
}

const origin = (page: Page) =>
  URL.canParse(page.url) ? new URL(page.url).origin : "";
const match = (page: Page, { roles, name }: Target) =>
  page.elements.filter(
    (item) =>
      roles.includes(item.role) &&
      (typeof name === "string"
        ? squash(item.name) === squash(name)
        : name.test(squash(item.name))),
  );
const tokens = (page: Page) => new Set(page.text.match(naver.password));

/** 어느 단계에서든 먼저 가려야 하는 화면. 로그인과 비밀번호 입력은 사용자만 한다. */
function blocked(page: Page): HandoffReason | undefined {
  if (![mailOrigin, accountOrigin].includes(origin(page))) return "unknown";
  if (naver.loginPath.test(new URL(page.url).pathname)) return "login";
  if (match(page, naver.passwordField).length)
    return match(page, naver.idField).length ? "login" : "identity";
}
/** 찾는 대상이 끝내 없을 때 사용자에게 알릴 까닭. */
function stuck(page: Page): HandoffReason {
  if (match(page, naver.signIn).length) return "login";
  return naver.approval.test(squash(page.text)) ? "identity" : "unknown";
}
/** 앱 비밀번호의 종류를 고르는 동작. 같은 종류가 둘 이상이면 고르지 않는다. */
function pickKind(page: Page) {
  for (const label of naver.kinds) {
    const found: PageAction[] = [
      ...page.elements.flatMap(({ ref, options }) => {
        const text = options?.find((o) => squash(o) === squash(label));
        return text ? [{ kind: "fill" as const, ref, text }] : [];
      }),
      ...match(page, { roles: naver.kindRoles, name: label }).map(
        ({ ref }) => ({ kind: "click" as const, ref }),
      ),
    ];
    if (found.length > 1) throw new Handoff("unknown");
    if (found[0]) return { label, action: found[0] };
  }
}
const canIssue = (page: Page) =>
  origin(page) === accountOrigin && match(page, naver.create).length > 0
    ? pickKind(page)
    : undefined;

/**
 * 사용자가 로그인한 전용 브라우저에서 IMAP을 켜거나 앱 비밀번호를 만든다.
 * 누를 대상이 하나로 정해지지 않으면 누르지 않고 화면을 사용자에게 넘긴다.
 */
export async function connectNaver({
  connect,
  core,
  browse,
  botId,
  leaseId,
  isOpen,
  signal,
  keepControl,
}: {
  connect: "imap" | "password";
  core: Core;
  browse: Browse;
  botId: string;
  leaseId: string;
  isOpen: () => boolean;
  signal: AbortSignal;
  /** 비밀번호가 보이는 화면을 치우지 못했다. 봇이 보지 못하게 제어권을 놓지 말아야 한다. */
  keepControl: () => void;
}): Promise<Connected> {
  let page: Page = { url: "", text: "", elements: [] };
  let created = false;

  // 만료됐거나 다른 화면이 가져간 제어권이면 새로 잡지 않고 거절된다.
  const renew = () =>
    core("computer/heartbeat", { botId, controlLeaseId: leaseId });
  async function send(command: PageCommand) {
    if (!isOpen()) throw new Problem("연결이 끊겨 작업을 멈췄어요.");
    await renew();
    if (signal.aborted) throw new Handoff("unknown");
    // 원래 오류에는 화면 내용이 담길 수 있어 버린다.
    return browse(command, signal).catch(() => {
      throw new Handoff("unknown");
    });
  }
  async function visit(command: PageCommand) {
    page = await send(command);
    const reason = created ? undefined : blocked(page);
    if (reason) throw new Handoff(reason);
  }
  const act = (action: PageAction) =>
    visit({ command: "act", actions: [action] });
  const click = ({ ref }: Control) => act({ kind: "click", ref });

  /** 화면이 늦게 그려질 수 있어 몇 번 다시 읽는다. 긴 화면에서는 목록이 잘리므로 마지막에는 이름으로 찾는다. */
  async function until<T>(read: (now: Page) => T | undefined, query?: string) {
    for (let left = 3; ; left--) {
      const found = read(page);
      if (found !== undefined) return found;
      if (!left) break;
      await sleep(500);
      await visit({ command: "snapshot" });
    }
    const last = page;
    if (query) {
      await visit({ command: "snapshot", query });
      // 이름으로 찾은 결과에는 본문이 없어서 같은 주소에서 방금 읽은 본문을 함께 본다.
      const text = page.url === last.url ? last.text : "";
      const listed = read({ ...page, text });
      if (listed !== undefined) return listed;
    }
    throw new Handoff(stuck(last));
  }
  const find = (target: Target, ready = (_: Page) => true) =>
    until(
      (now) => {
        const found = ready(now) ? match(now, target) : [];
        if (found.length > 1) throw new Handoff("unknown");
        return found[0];
      },
      typeof target.name === "string" ? target.name : undefined,
    );

  async function imapSwitch() {
    await visit({ command: "navigate", url: naver.mail });
    for (const step of naver.imapPath) await click(await find(step));
    return find(naver.imapOn, (now) => naver.imapPanel.test(squash(now.text)));
  }
  async function turnOnImap(): Promise<Connected> {
    let use = await imapSwitch();
    if (use.value === "unchecked") {
      await click(use);
      await click(await find(naver.save));
      // 저장됐는지는 설정을 처음부터 다시 열어 확인한다.
      use = await imapSwitch();
    }
    if (use.value !== "checked") throw new Handoff("unknown");
    return { state: "done" };
  }

  async function openIssuer() {
    // 방금 본인 확인을 마치고 온 화면이면 그대로 이어 간다. 빈 새 탭은 읽을 수 없어서 실패해도 넘어간다.
    await visit({ command: "snapshot" }).catch((error) => {
      if (!(error instanceof Handoff)) throw error;
    });
    if (canIssue(page)) return;
    await visit({ command: "navigate", url: naver.security });
    const manage = await find(naver.twoFactorManage, (now) => {
      if (
        !match(now, naver.twoFactorManage).length &&
        match(now, naver.twoFactorOff).length
      )
        throw new Handoff("twoFactor");
      return true;
    });
    await click(manage);
  }
  async function issue(): Promise<Connected> {
    await openIssuer();
    const kind = await until(canIssue);
    await act(kind.action);
    if (kind.label === naver.customKind)
      await act({
        kind: "fill",
        ref: (await find(naver.nameField)).ref,
        text: naver.appName,
      });
    const create = await find(naver.create);
    const before = tokens(page);
    created = true;
    await click(create);
    const password = await until((now) => {
      const fresh = [...tokens(now)].filter((token) => !before.has(token));
      if (fresh.length > 1 || origin(now) !== accountOrigin)
        throw new Handoff("copy");
      return fresh[0];
    });
    await clear();
    return { state: "issued", password };
  }
  /** 비밀번호가 보이는 화면을 치운다. 옮기지 못하면 컴퓨터를 꺼서 봇이 보지 못하게 한다. */
  async function clear() {
    try {
      await renew();
      await browse(
        { command: "navigate", url: naver.mail },
        AbortSignal.timeout(10000),
      );
    } catch {
      await core("computer/stop", { botId }).catch(keepControl);
    }
  }

  try {
    return await (connect === "imap" ? turnOnImap() : issue());
  } catch (error) {
    // 넘겨받을 앱이 남아 있을 때만 화면을 그대로 둔다.
    if (error instanceof Handoff && isOpen())
      return { state: "handoff", reason: created ? "copy" : error.reason };
    if (created) await clear();
    throw error;
  }
}
