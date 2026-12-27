// @vitest-environment jsdom
import { router } from "expo-router";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { personalGoogle } from "../../lib/integrations/personal-google";
import { Service, ServiceList } from "./connection-list";

const fake = vi.hoisted(() => ({
  ask: vi.fn(),
  run: vi.fn(),
  shared: false,
  accounts: [] as { enabled: boolean; oauthStatus: string }[],
  reviews: { ready: true, running: [] as object[] },
  day: {} as { mailbox?: { connected: boolean }; birthdays?: object | null },
}));
vi.mock(
  "../settings/settings-group",
  async () => (await import("./settings-rows.test-support")).settingsRows,
);
vi.mock("../ui/list-search-input", () => ({
  ListSearchInput: ({ setQuery }: { setQuery: (text: string) => void }) =>
    createElement("input", {
      "aria-label": "검색",
      onChange: (event: { target: { value: string } }) => setQuery(event.target.value),
    }),
}));
vi.mock("./connection-parts", () => ({ Mark: () => null, ServiceIcon: () => null }));
vi.mock("../../lib/api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("../../lib/meetings/personal-api", () => ({ requestPersonal: vi.fn() }));
vi.mock("../../lib/phone-data/birthdays", () => ({ birthdayPhone: () => true }));
vi.mock("../../lib/query/query", () => ({
  accountQuery: () => "day",
}));
vi.mock("../../lib/query/screen-query", () => ({
  useScreenQuery: (read: string) => ({
    data: read === "day" ? fake.day : undefined,
  }),
}));
vi.mock("../../lib/integrations/mail-reviews", () => ({
  useRunningMailReviews: () => fake.reviews,
}));
vi.mock("../../lib/bots/main-bot", () => ({
  useMainBot: () => ({
    me: { userId: "me" },
    main: { id: "mine", spaceId: "home", name: "비서" },
    spaces: { data: { spaces: [{ id: "home", shared: fake.shared }] } },
  }),
}));
vi.mock("../../lib/composer/chat-prompt", () => ({
  leaveChatPrompt: (_: string, __: object, prompt: string) => fake.ask(prompt),
}));
vi.mock("./Birthdays", () => ({ Birthdays: () => null }));
vi.mock("./PeopleConnections", () => ({ PeopleConnections: () => null }));
vi.mock("./DeviceSources", () => ({
  readsAppAlerts: false,
  DeviceSources: ({ part }: { part: string }) => createElement("i", null, part),
}));
vi.mock("./GoogleConnections", () => ({
  GoogleConnections: ({ service }: { service: string }) => createElement("i", null, service),
  useGoogle: () => ({
    list: { data: [] },
    busy: false,
    notice: "",
    problem: "",
    connect: { run: fake.run, pending: false },
    rows: personalGoogle.map((preset) => {
      const accounts = preset.id === "gmail" ? fake.accounts : [];
      const connected = accounts.filter((item) => item.oauthStatus === "connected").length;
      return { preset, accounts, connected };
    }),
  }),
}));

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  fake.accounts = [];
  fake.day = { mailbox: { connected: true }, birthdays: null };
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});
const show = () => act(async () => root.render(<ServiceList />));
const names = () => [...host.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"));
const tap = (name: string) =>
  act(async () => host.querySelector<HTMLElement>(`button[aria-label="${name}"]`)!.click());
const service = (id: string) => ({
  pathname: "/today",
  params: { section: "connections", service: id },
});

it("처음 잇는 구글은 한 번 눌러 바로 로그인하고, 이은 것은 위에 모아 상세를 연다", async () => {
  await show();
  expect(host.querySelector("section")!.textContent).toMatch(/^연결됨네이버/);
  await tap("Gmail, 연결하기");
  expect(fake.run).toHaveBeenCalledWith({ preset: expect.objectContaining({ id: "gmail" }) });
  expect(router.push).not.toHaveBeenCalled();
  await tap("네이버, 연결됨");
  expect(router.push).toHaveBeenCalledWith(service("naver"));
});

it("로그인이 풀린 계정은 새로 잇지 않고 상세에서 다시 로그인하게 한다", async () => {
  fake.accounts = [{ enabled: true, oauthStatus: "reconnect" }];
  await show();
  expect(host.textContent).toContain("다시 로그인해 주세요");
  await tap("Gmail, 메일 정리하고 답장 쓰기");
  expect(fake.run).not.toHaveBeenCalled();
  expect(router.push).toHaveBeenCalledWith(service("gmail"));
});

it("다른 공간에서 자동 확인을 하고 있으면 로그인하지 않고 끌 수 있는 상세를 연다", async () => {
  fake.reviews.running = [{}];
  await show();
  await tap("Gmail, 메일 정리하고 답장 쓰기");
  expect(fake.run).not.toHaveBeenCalled();
  expect(router.push).toHaveBeenCalledWith(service("gmail"));
  fake.reviews.running = [];
});

it("이 폰이나 서버가 못 하는 것은 보이지 않는다", async () => {
  fake.day = { mailbox: { connected: false } };
  await show();
  expect(names().join()).not.toMatch(/앱 알림|생일/);
});

it("찾는 앱이 없으면 그 이름으로 비서에게 연결을 부탁한다", async () => {
  await show();
  const input = host.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "배달");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(names()).toEqual(["“배달” 연결 부탁하기", "모든 앱 보기"]);
  await tap("“배달” 연결 부탁하기");
  expect(fake.ask).toHaveBeenCalledWith("배달 쓸 수 있게 연결해 줘");
});

it("상세에서 할 말을 누르면 비서의 대화에 그 말을 채운다", async () => {
  const asks = ["네이버 메일에 온 중요한 소식 알려 줘"];
  await act(async () => root.render(<Service id="naver" asks={asks} />));
  expect(host.querySelector("i")!.textContent).toBe("naver");
  await tap("네이버 메일에 온 중요한 소식 알려 줘");
  expect(fake.ask.mock.lastCall![0]).toBe("네이버 메일에 온 중요한 소식 알려 줘");
});

it("여럿이 쓰는 공간의 비서에게는 읽지 못하는 네이버 메일을 부탁하라고 하지 않는다", async () => {
  fake.shared = true;
  try {
    for (const [id, shown] of [
      ["naver", false],
      ["gmail", true],
    ] as const) {
      await act(async () => root.render(<Service id={id} asks={["메일 알려 줘"]} />));
      expect(names().includes("메일 알려 줘"), id).toBe(shown);
    }
  } finally {
    fake.shared = false;
  }
});
