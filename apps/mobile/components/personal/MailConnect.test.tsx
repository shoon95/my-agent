// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ActionError } from "../../lib/meetings/personal-api";
import { MailConnect } from "./MailConnect";
import { mailReading } from "./mail-reading";

const secret = "KX82MQ4T9ZLB";
const fake = vi.hoisted(() => ({
  log: [] as string[],
  prepare: vi.fn(),
  keep: vi.fn(),
  naver: vi.fn(),
  open: vi.fn(),
  today: vi.fn(),
  connected: vi.fn(),
  busy: vi.fn(),
}));
vi.mock("expo-router", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("react-native", () => ({
  Linking: { openURL: vi.fn() },
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  View: ({ children }: { children: ReactNode }) => createElement("div", null, children),
  Text: ({ children }: { children: ReactNode }) => createElement("p", null, children),
  TextInput: (p: {
    accessibilityLabel: string;
    value: string;
    onChangeText: (value: string) => void;
  }) =>
    createElement("input", {
      "aria-label": p.accessibilityLabel,
      value: p.value,
      onInput: (e: { currentTarget: { value: string } }) => p.onChangeText(e.currentTarget.value),
      onChange: () => {},
    }),
}));
vi.mock("../../lib/native/native", () => ({ useMobileTokens: () => ({}) }));
vi.mock("../native/native-action-button", () => ({
  NativeActionButton: (p: { label: string; onPress: () => void; disabled: boolean }) =>
    createElement("button", { type: "button", onClick: p.onPress, disabled: p.disabled }, p.label),
}));
vi.mock(
  "../settings/settings-group",
  async () => (await import("./settings-rows.test-support")).settingsRows,
);
vi.mock("../../lib/meetings/personal-api", () => ({
  ActionError: class extends Error {},
  mailTimeout: 70000,
  requestPersonal: fake.today,
}));
vi.mock("../../lib/meetings/naver", () => ({ requestNaver: fake.naver, openNaver: fake.open }));

let root: Root;
let host: HTMLElement;
const keeper = { prepare: fake.prepare, keep: fake.keep };
const reply = (data: object, ok = true) => ({ ok, data, release: async () => log("release") });
const handoff = (reason: string) => reply({ state: "handoff", reason, leaseId: "held" });
const log = (entry: string) => void fake.log.push(entry);
/** 네이버 요청마다 차례로 돌려줄 답. */
const answers = (...list: object[]) =>
  fake.naver.mockImplementation(async (view: string) => {
    log(view);
    return list.shift();
  });
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetAllMocks();
  fake.log.length = 0;
  fake.prepare.mockResolvedValue(undefined);
  fake.keep.mockImplementation(async (value: string) => log("keep:" + value));
  fake.open.mockImplementation(async (_, title: string) => {
    log("open:" + title);
    return true;
  });
  fake.today.mockImplementation(async () => {
    log("attach");
    return { mailbox: "ready" };
  });
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});
const button = (label: string) =>
  Array.from(host.querySelectorAll("button")).find((b) => b.textContent === label);
async function click(label: string) {
  expect(button(label)?.disabled, label).toBe(false);
  await act(async () => button(label)!.click());
}
const input = (label: string) => host.querySelector<HTMLInputElement>(`[aria-label="${label}"]`);
async function type(label: string, value: string) {
  await act(async () => {
    const field = input(label)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function render(withKeeper = true) {
  await act(async () =>
    root.render(
      <MailConnect
        generation={1}
        keeper={withKeeper ? keeper : undefined}
        onBusy={fake.busy}
        onConnected={fake.connected}
      />,
    ),
  );
  await type("네이버 메일 주소", "Moa@naver.com");
}

it("tells what is read before connecting, whoever keeps the password", async () => {
  for (const withKeeper of [true, false]) {
    await render(withKeeper);
    expect(host.textContent).toContain("AI 모델 회사로 전달돼요");
    expect(host.textContent).not.toContain(mailReading);
    const row = Array.from(host.querySelectorAll("button")).find((item) =>
      item.textContent?.startsWith("비서가 메일에서 보는 것"),
    );
    await act(async () => row!.click());
    expect(host.textContent).toContain(mailReading);
    expect(host.textContent?.includes("비밀번호는 이 폰에만")).toBe(withKeeper);
    await act(async () => root.render(null));
  }
});

it("connects with one tap and keeps the password on the phone before the server checks it", async () => {
  answers(reply({ state: "done" }), reply({ state: "issued", password: secret }));
  await render();
  await click("네이버 메일 연결");
  expect(fake.log).toEqual(["imap", "password", "keep:" + secret, "attach"]);
  expect(fake.today).toHaveBeenCalledWith(
    1,
    "today",
    { action: "attachMail", mail: "moa@naver.com", password: secret, keep: "phone" },
    70000,
  );
  expect(fake.connected).toHaveBeenCalledWith({ mailbox: "ready" });
  expect(host.innerHTML).not.toContain(secret);
  expect(fake.busy.mock.calls).toEqual([[true], [false]]);
});

it("opens Naver for the person and continues only when they ask, without repeating IMAP", async () => {
  answers(
    handoff("login"),
    reply({ state: "done" }),
    handoff("identity"),
    reply({ state: "issued", password: secret }),
  );
  await render();
  await click("네이버 메일 연결");
  expect(fake.log).toEqual(["imap", "open:네이버에 로그인"]);
  expect(host.textContent).toContain("이어서 연결을 눌러 주세요");
  await click("이어서 연결");
  expect(fake.log.slice(2)).toEqual(["imap", "password", "open:네이버 본인 확인"]);
  await click("이어서 연결");
  expect(fake.log.slice(5)).toEqual(["password", "keep:" + secret, "attach"]);
});

it("an unreadable password is typed once by the person, then cleared from Naver's screen", async () => {
  answers(reply({ state: "done" }), handoff("copy"), reply({ leaseId: "held" }));
  await render();
  await click("네이버 메일 연결");
  expect(fake.log).toEqual(["imap", "password", "open:앱 비밀번호 적어 두기"]);
  expect(fake.today).not.toHaveBeenCalled();
  // 다시 맡기면 앱 비밀번호가 하나 더 생긴다.
  expect(button("자동으로 연결하기")).toBeUndefined();
  await type("앱 비밀번호", secret);
  await click("입력한 비밀번호로 연결");
  expect(fake.log.slice(3)).toEqual(["mail", "release", "keep:" + secret, "attach"]);
  expect(fake.connected).toHaveBeenCalledOnce();
});

it("a password left on Naver's screen is cleared when the person gives up, and retried once", async () => {
  answers(reply({ state: "done" }), handoff("copy"), reply({}, false), reply({ leaseId: "held" }));
  fake.today.mockRejectedValueOnce(new ActionError("로그인하지 못했어요."));
  await render();
  await click("네이버 메일 연결");
  await type("앱 비밀번호", secret);
  await click("입력한 비밀번호로 연결");
  expect(fake.log.slice(3)).toEqual(["mail", "keep:" + secret, "keep:"]);
  await act(async () => root.render(null));
  expect(fake.log.slice(6)).toEqual(["mail", "release"]);
});

it("asks to try again when Naver's screen could not be opened", async () => {
  answers(handoff("login"));
  fake.open.mockResolvedValue(false);
  await render();
  await click("네이버 메일 연결");
  expect(host.textContent).toContain("다시 시도해 주세요");
  expect(button("이어서 연결")).toBeUndefined();
});

it("an unexpected Naver screen falls back to typing the password", async () => {
  answers(handoff("something-new"), reply({ state: "done" }), handoff("unknown"));
  await render();
  await click("네이버 메일 연결");
  expect(fake.log).toEqual(["imap", "open:네이버 화면 확인"]);
  expect(input("앱 비밀번호")).not.toBeNull();
  expect(host.textContent).toContain("메일 설정 맡기기로 메일 접근(IMAP)을 켠 뒤");
  await click("자동으로 연결하기");
  expect(host.textContent).not.toContain("메일 설정 맡기기로");
});

it("a created password survives any failure and is forgotten only when the server refuses it", async () => {
  for (const [step, error, kept] of [
    [fake.today, new ActionError("로그인하지 못했어요."), ["keep:" + secret, "keep:"]],
    [fake.today, new Error("offline"), ["keep:" + secret]],
    [fake.keep, new Error("keystore"), []],
  ] as const) {
    fake.log.length = 0;
    answers(reply({ state: "done" }), reply({ state: "issued", password: secret }));
    step.mockRejectedValueOnce(error);
    await render();
    await click("네이버 메일 연결");
    expect(fake.log.slice(2)).toEqual(kept);
    expect(input("앱 비밀번호")!.value).toBe(secret);
    expect(button("자동으로 연결하기")).toBeUndefined();
    expect(fake.connected).not.toHaveBeenCalled();
    await act(async () => root.render(null));
  }
});

it("nothing starts with a wrong address or blocked notifications", async () => {
  await render();
  await type("네이버 메일 주소", "moa@example.test");
  await click("네이버 메일 연결");
  expect(host.textContent).toContain("주소를 끝까지 입력");
  await type("네이버 메일 주소", "moa@naver.com");
  fake.prepare.mockRejectedValueOnce(new Error("blocked"));
  await click("네이버 메일 연결");
  expect(host.textContent).toContain("알림을 허용해 주세요");
  expect(fake.log).toEqual([]);
});

it("a phone that cannot keep the password offers only the existing server connection", async () => {
  await render(false);
  expect(button("네이버 메일 연결")).toBeUndefined();
  await type("앱 비밀번호", secret);
  await click("입력한 비밀번호로 연결");
  expect(fake.today.mock.calls[0]![2]).toEqual({
    action: "attachMail",
    mail: "moa@naver.com",
    password: secret,
  });
  expect(fake.keep).not.toHaveBeenCalled();
});
