import assert from "node:assert/strict";
import test from "node:test";
import { resolve } from "node:path";
import { naverRequest, openMailBrowser, type Core } from "../src/mail-browser";
import { connectNaver } from "../src/naver-connect";
import type { Browse, Page } from "../src/naver-page";
import { fixture } from "./mail-browser.test";

const secret = "KX82MQ4T9ZLB";
const issued = { state: "issued", password: secret };
const mail = "https://mail.naver.com/";
const account = "https://nid.naver.com/user2/help/myInfoV2?m=viewSecurity";
type Item = Omit<Page["elements"][number], "ref">;
const item = (role: string, name: string, value?: string): Item => ({
  role,
  name,
  value,
});

/** 화면 상태를 가진 가짜 네이버. ref는 화면과 이름을 합친 값이다. */
function fakeNaver() {
  const site = {
    at: "blank",
    signedIn: true,
    twoFactor: true,
    verified: true,
    imap: false,
    pop3: false,
    // 이 이름을 누르면 바뀌기 전 화면이 한 번 더 보인다
    slow: "",
    // 화면이 길어 이름으로 찾아야만 목록에 나오는 대상
    cut: "",
    draft: false,
    saved: 0,
    created: 0,
    clicks: [] as string[],
    typed: [] as string[],
    // 만들기를 누른 뒤 화면에 새로 나타나는 글자
    shown: "비밀번호 " + secret,
    kind: item("radio", "안드로이드", "unchecked"),
    extra: [] as Item[],
    fail: (_: Parameters<Browse>[0]) => false,
    visible: () => JSON.stringify(render()).includes(secret),
  };
  type Screen = [url: string, text: string, ...items: Item[]];
  const screens: Record<string, () => Screen> = {
    mail: () => [mail, "", item("link", "환경설정")],
    settings: () => [mail, "", item("link", "POP3/IMAP 설정")],
    pop3: () => [
      mail,
      "POP3/SMTP 사용",
      item("tab", "IMAP/SMTP  설정"),
      item("radio", "사용함", "unchecked"),
      item("button", "저장"),
    ],
    imap: () => [
      mail,
      "IMAP/SMTP 사용",
      item("radio", "사용함", site.draft ? "checked" : "unchecked"),
      item("radio", "사용 안함", site.draft ? "unchecked" : "checked"),
      item("button", "저장"),
    ],
    security: () => [
      account,
      "최근 로그인 기록 aa11bb22cc33",
      item("button", "2단계 인증 " + (site.twoFactor ? "관리" : "설정")),
    ],
    issue: () =>
      site.verified
        ? [
            account,
            // 만들기 전부터 있던 번호는 비밀번호로 보면 안 된다
            "sample12345678@naver.com 기기 번호 QA51WS62ED73 " +
              (site.created ? site.shown : ""),
            site.kind,
            item("button", "생성하기"),
            ...site.extra,
          ]
        : [account, "", item("textbox", "비밀번호")],
  };
  const login: Screen = [
    "https://nid.naver.com/nidlogin.login?url=x",
    "",
    item("textbox", "아이디"),
    item("textbox", "비밀번호"),
  ];
  function render(): Page {
    if (site.at === "blank") throw Error("internal page");
    const [url, text, ...items] = site.signedIn ? screens[site.at]() : login;
    const elements = items.map((i) => ({ ...i, ref: site.at + "|" + i.name }));
    const lines = elements.map((e) => `- ${e.role} "${e.name}" [ref=e1]`);
    return { url, text: [text, ...lines].join("\n"), elements };
  }
  const next: Record<string, () => void> = {
    환경설정: () => (site.at = "settings"),
    "POP3/IMAP 설정": () => (site.at = "pop3"),
    "IMAP/SMTP  설정": () => {
      site.at = "imap";
      site.draft = site.imap;
    },
    사용함: () => (site.draft = true),
    저장: () => {
      site.saved++;
      site.imap = site.draft;
    },
    "2단계 인증 관리": () => (site.at = "issue"),
    생성하기: () => site.created++,
  };
  const browse: Browse = async (command) => {
    if (command.command === "navigate" && !site.fail(command))
      site.at = command.url === mail ? "mail" : "security";
    if (command.command === "act") {
      const [action] = command.actions;
      if (action.kind === "fill") site.typed.push(action.text);
      else {
        const before = render();
        const [at, name] = action.ref.split("|");
        site.clicks.push(name);
        if (at === "pop3" && name === "사용함") site.pop3 = true;
        else next[name]?.();
        if (name === site.slow) return before;
      }
    }
    if (site.fail(command)) throw Error("stdout " + secret);
    const page = render();
    const query = command.command === "snapshot" ? command.query : undefined;
    // 본체 도구는 이름으로 찾으면 본문 없이 맞는 대상만 돌려준다.
    if (query)
      return {
        ...page,
        text: "",
        elements: page.elements.filter((e) => e.name === query),
      };
    return {
      ...page,
      elements: page.elements.filter((e) => e.name !== site.cut),
    };
  };
  return { site, browse };
}

function setup(user = "naver-user") {
  const f = fixture(user);
  f.bots.push(f.bot);
  const { site, browse } = fakeNaver();
  const client = { open: true };
  // 봇이 화면을 볼 수 있게 되는 순간에 비밀번호가 남아 있으면 안 된다.
  const core: Core = async (method, data) => {
    if (method === "computer/release" && site.at !== "blank")
      assert.equal(site.visible(), false);
    if (method === "computer/stop") site.at = "blank";
    return f.core(method, data);
  };
  const run = (view: "imap" | "password", through = core) =>
    openMailBrowser(
      user,
      through,
      true,
      () => client.open,
      naverRequest(view, undefined),
      () => browse,
    );
  const handoff = (reason: string) => ({
    state: "handoff",
    reason,
    botId: f.bot.id,
    spaceId: f.bot.spaceId,
    leaseId: "lease-one",
  });
  return { f, site, browse, client, core, run, handoff };
}

test("IMAP is turned on once, checked again, and left alone when already on", async () => {
  const { f, site, run } = setup();
  assert.deepEqual(await run("imap"), { state: "done" });
  assert.deepEqual([site.imap, site.saved], [true, 1]);
  assert.equal(f.machine.controlHolder, "none");
  assert.deepEqual(await run("imap"), { state: "done" });
  assert.equal(site.saved, 1);
});

test("a late IMAP screen never changes the POP3 setting shown before it", async () => {
  const { site, run } = setup();
  site.slow = "IMAP/SMTP  설정";
  assert.deepEqual(await run("imap"), { state: "done" });
  assert.deepEqual([site.imap, site.pop3], [true, false]);
});

test("a control cut from a long screen is found by name, but only on a checked screen", async () => {
  const long = setup();
  long.site.cut = "사용함";
  assert.deepEqual(await long.run("imap"), { state: "done" });
  assert.equal(long.site.imap, true);
  const moved = setup();
  moved.site.cut = "환경설정";
  moved.site.fail = (c) => {
    if (c.command === "snapshot" && c.query) moved.site.signedIn = false;
    return false;
  };
  assert.deepEqual(await moved.run("imap"), moved.handoff("login"));
  assert.deepEqual(moved.site.clicks, []);
});

test("IMAP that does not stay on is handed to the user instead of saved again", async () => {
  const { site, run, handoff } = setup();
  Object.defineProperty(site, "imap", { get: () => false, set: () => {} });
  assert.deepEqual(await run("imap"), handoff("unknown"));
  assert.equal(site.saved, 1);
});

test("signing in stays with the user, and the same request then continues", async () => {
  const { f, site, core, run, handoff } = setup();
  site.signedIn = false;
  assert.deepEqual(await run("imap"), handoff("login"));
  assert.equal(f.machine.controlHolder, "user");
  assert.deepEqual(site.clicks, []);
  await core("computer/release", {});
  assert.deepEqual(await run("password"), handoff("login"));
  await core("computer/release", {});
  site.signedIn = true;
  assert.deepEqual(await run("imap"), { state: "done" });
});

test("two-step verification is never turned on for the user", async () => {
  const { f, site, run, handoff } = setup();
  site.twoFactor = false;
  assert.deepEqual(await run("password"), handoff("twoFactor"));
  assert.deepEqual(site.clicks, []);
  assert.equal(f.machine.controlHolder, "user");
});

test("a password is issued once after the user verifies, then cleared from the screen", async () => {
  const { f, site, core, run, handoff } = setup();
  site.verified = false;
  assert.deepEqual(await run("password"), handoff("identity"));
  await core("computer/release", {});
  site.verified = true;
  assert.deepEqual(await run("password"), issued);
  assert.equal(site.created, 1);
  assert.equal(site.at, "mail");
  assert.equal(f.machine.controlHolder, "none");
  assert.ok(!JSON.stringify(f.calls).includes(secret));
});

test("a custom kind gets the assistant's name, from a list or a radio", async () => {
  for (const [kind, typed] of [
    [item("radio", "직접 입력", "unchecked"), ["모아 비서"]],
    [
      { ...item("combobox", "종류"), options: ["안드로이드", "직접 입력"] },
      ["직접 입력", "모아 비서"],
    ],
  ] as [Item, string[]][]) {
    const { site, run } = setup();
    site.kind = kind;
    site.extra = [item("textbox", "종류 이름")];
    assert.deepEqual(await run("password"), issued);
    assert.deepEqual(site.typed, typed);
  }
});

test("an unreadable or ambiguous password is left on screen for the user", async () => {
  for (const shown of [
    "비밀번호는 KX82 MQ4T 9ZLB",
    `${secret} 또는 QW12ER34TY56`,
    "Thunderbird 연결",
  ]) {
    const { f, site, run, handoff } = setup();
    site.shown = shown;
    assert.deepEqual(await run("password"), handoff("copy"));
    assert.equal(site.created, 1);
    assert.equal(f.machine.controlHolder, "user");
  }
});

test("a failed create click is never pressed again", async () => {
  const { site, run, handoff } = setup();
  site.fail = () => site.created > 0;
  assert.deepEqual(await run("password"), handoff("copy"));
  assert.equal(site.created, 1);
});

test("an ambiguous or missing target is not pressed", async () => {
  const two = setup();
  two.site.extra = [item("link", "새 비밀번호 생성")];
  assert.deepEqual(await two.run("password"), two.handoff("unknown"));
  assert.equal(two.site.created, 0);
  const none = setup();
  none.site.kind = item("radio", "아이폰", "unchecked");
  assert.deepEqual(await none.run("password"), none.handoff("unknown"));
  assert.equal(none.site.created, 0);
});

test("a password that cannot be cleared from the screen stops the computer", async () => {
  const { f, site, run } = setup();
  site.fail = (c) => site.created > 0 && c.command === "navigate";
  assert.deepEqual(await run("password"), issued);
  assert.ok(f.calls.some(({ method }) => method === "computer/stop"));
});

test("control is kept until a shown password can be cleared or stopped", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pass = async () => {
    t.mock.timers.tick(20000);
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  for (const open of [true, false]) {
    const { f, site, client, core, run } = setup();
    if (!open) site.shown = secret + " QW12ER34TY56";
    site.fail = (c) => {
      if (site.created) client.open = open;
      return site.created > 0 && c.command === "navigate";
    };
    const asked: string[] = [];
    let stuck = true;
    const result = run("password", async (method, data) => {
      asked.push(method);
      if (method === "computer/stop" && stuck) throw Error("timeout");
      return core(method, data);
    });
    if (open) assert.deepEqual(await result, issued);
    else await assert.rejects(result);
    assert.equal(site.visible(), true);
    assert.equal(f.machine.controlHolder, "user");
    assert.ok(!asked.includes("computer/release"));
    const again = ["computer/heartbeat", "computer/stop"];
    asked.length = 0;
    await pass();
    assert.deepEqual(asked, again);
    stuck = false;
    await pass();
    await pass();
    assert.deepEqual(asked, [...again, ...again, "computer/release"]);
    // 끝내 끄지 못해도 끝없이 되풀이하지 않는다.
    if (!open) continue;
    const other = setup();
    other.site.fail = (c) => other.site.created > 0 && c.command === "navigate";
    let stops = 0;
    await other.run("password", async (method, data) => {
      if (method === "computer/stop" && ++stops) throw Error("timeout");
      return other.core(method, data);
    });
    for (let i = 0; i < 15; i++) await pass();
    assert.equal(stops, 11);
  }
});

test("a changed lease or a closed phone stops the work and gives control back", async () => {
  for (const at of [2, 5]) {
    const { f, site, core, run } = setup();
    let renewed = 0;
    await assert.rejects(
      run("password", async (method, data) => {
        if (method === "computer/heartbeat" && ++renewed === at)
          throw Error("Computer control ended.");
        return core(method, data);
      }),
      /control ended/,
    );
    // 끝난 제어권을 새로 잡으면 아무도 놓지 않아 다시 열 수 없다.
    const taken = f.calls.filter((c) => c.method === "computer/takeover");
    assert.equal(taken.length, 1);
    assert.equal(f.calls.at(-1)?.method, "computer/release");
    assert.equal(site.created, 0);
  }
  for (const until of ["2단계 인증 관리", "생성하기"]) {
    const { f, site, client, run } = setup();
    site.shown = secret + " QW12ER34TY56";
    site.fail = () => {
      if (site.clicks.at(-1) === until) client.open = false;
      return false;
    };
    await assert.rejects(run("password"));
    assert.equal(f.calls.at(-1)?.method, "computer/release");
    assert.equal(f.machine.controlHolder, "none");
  }
});

test("a used-up time budget hands the screen over without another command", async () => {
  const { f, site, browse, core } = setup();
  await core("computer/takeover", {});
  assert.deepEqual(
    await connectNaver({
      connect: "imap",
      core,
      browse,
      botId: f.bot.id,
      leaseId: "lease-one",
      isOpen: () => true,
      signal: AbortSignal.abort(),
      keepControl: () => assert.fail("치울 화면이 없습니다."),
    }),
    { state: "handoff", reason: "unknown" },
  );
  assert.equal(site.at, "blank");
});

test("the web app cannot ask for a password or the IMAP change", async () => {
  const { f, browse, core } = setup();
  for (const view of ["imap", "password"])
    await assert.rejects(
      openMailBrowser(
        "naver-user",
        core,
        false,
        () => true,
        naverRequest(view, undefined),
        () => browse,
      ),
      /휴대폰/,
    );
  assert.deepEqual(f.calls, []);
});

test("the container script only accepts listed commands and Naver addresses", async () => {
  const { pageCommand } = await import(resolve("ops/naver-page.mjs"));
  const click = { kind: "click", ref: "e1" };
  assert.deepEqual(
    pageCommand({ command: "act", actions: [{ ...click, approved: true }] }),
    { command: "act", actions: [click] },
  );
  for (const allowed of [
    { command: "navigate", url: mail },
    { command: "snapshot" },
  ])
    assert.deepEqual(pageCommand(allowed), allowed);
  for (const input of [
    {},
    { command: "purchase_check" },
    ...[
      "http://mail.naver.com/",
      "https://mail.naver.com.example.test/",
      "https://mail.naver.com:8443/",
      "https://user:pw@mail.naver.com/",
      "https://pay.naver.com/",
      "javascript:alert(1)",
    ].map((url) => ({ command: "navigate", url })),
    { command: "act", actions: [] },
    { command: "act", actions: [click, click] },
    { command: "act", actions: [{ kind: "upload", ref: "e1" }] },
    { command: "act", actions: [{ kind: "fill", ref: "e1" }] },
  ])
    assert.throws(() => pageCommand(input), /^Error: command$/);
});
