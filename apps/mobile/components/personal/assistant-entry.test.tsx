// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MailBrowser } from "./MailBrowser";
import { MiniApps } from "./MiniApps";

const fake = vi.hoisted(() => ({
  alert: vi.fn(),
  fetch: vi.fn(),
  push: vi.fn(),
  rpc: vi.fn(),
  select: vi.fn(),
  draft: vi.fn(),
  pages: vi.fn(),
  generation: 1,
  context: {
    headers: { authorization: "Bearer fixture", "x-rakazo-space-id": "one" },
    selectionGeneration: 1,
    sessionGeneration: 1,
    apiBase: "https://example.test",
  },
}));
vi.mock("expo-router", () => ({ useRouter: () => ({ push: fake.push }) }));
vi.mock("react-native", () => ({
  Alert: { alert: fake.alert },
  View: ({ children }: { children: ReactNode }) => createElement("div", null, children),
  Text: ({ children }: { children: ReactNode }) => createElement("span", null, children),
  TextInput: ({ value }: { value: string }) => createElement("textarea", { value, readOnly: true }),
  Pressable: ({ children, onPress }: { children: ReactNode; onPress: () => void }) =>
    createElement("button", { onClick: onPress }, children),
}));
vi.mock("../../lib/native/native", () => ({
  useMobileTokens: () => ({}),
  useResolvedAppearance: () => "dark",
}));
vi.mock(
  "../settings/settings-group",
  async () => (await import("./settings-rows.test-support")).settingsRows,
);
vi.mock("../native/native-action-button", () => ({
  NativeActionButton: ({
    label,
    onPress,
    disabled,
  }: {
    label: string;
    onPress: () => void;
    disabled: boolean;
  }) => createElement("button", { onClick: onPress, disabled }, label),
}));
vi.mock("../native/native-symbol", () => ({ NativeSymbol: () => null }));
vi.mock("../../lib/api/api", () => ({
  captureApiRequestContext: async () => fake.context,
  currentApiBase: () => fake.context.apiBase,
  currentSpaceSelectionGeneration: () => fake.generation,
  rpc: fake.rpc,
}));
vi.mock("../../lib/api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("../../lib/api/server-headers", () => ({ fetchServer: fake.fetch }));
vi.mock("../../lib/query/query", () => ({
  rpcQuery: (q: string) => q,
  accountRpcQuery: (q: string) => q,
  refreshRpcQueries: vi.fn(),
}));
vi.mock("../../lib/query/screen-query", () => ({
  useScreenQuery: (q: string) =>
    q === "me"
      ? { data: { userId: "me" } }
      : {
          data: [
            { name: "메일", id: "mail", spawnKey: "personal:naver:me" },
            { name: "Chief", id: "chief" },
            { name: "Studio", id: "studio" },
          ],
        },
}));
vi.mock("../../lib/pages/use-paged-pages", () => ({ usePagedPages: fake.pages }));
vi.mock("../../lib/messages/message-action-sheet", () => ({
  presentMessageActionSheet: fake.select,
}));
vi.mock("../../lib/composer/composer-draft", () => ({
  composerDraftScope: () => "selected",
  readComposerDraft: () => undefined,
  writeComposerDraft: fake.draft,
}));
vi.mock("../../lib/composer/composer-offer", () => ({ offerComposerText: vi.fn() }));

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  fake.generation = 1;
  fake.pages.mockImplementation(({ botId }: { botId: string }) => ({
    listed: { status: "ready", items: [{ id: "page-" + botId, title: "출석부" }] },
  }));
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});
async function click(label: string) {
  const button = Array.from(host.querySelectorAll("button")).find((b) => b.textContent === label);
  expect(button).toBeDefined();
  await act(async () => button!.click());
}
it("opens a page for the chosen bot and drafts only after an explicit request", async () => {
  await act(async () => root.render(<MiniApps />));
  expect(fake.pages).toHaveBeenCalledWith({ botId: "chief" });
  await click("봇 변경");
  const actions = fake.select.mock.calls[0]![0].actions;
  expect(actions.map((x: { text: string }) => x.text)).toEqual(["Chief", "Studio"]);
  await act(async () => actions[1].onPress());
  await click("출석부");
  expect(fake.push).toHaveBeenCalledWith({ pathname: "/page", params: { pageId: "page-studio" } });
  await click("스터디 출석부");
  expect(fake.draft).not.toHaveBeenCalled();
  await click("대화에서 요청하기");
  expect(fake.draft).toHaveBeenCalledWith("selected", expect.stringContaining("스터디 출석부"), []);
  expect(fake.push).toHaveBeenCalledWith({ pathname: "/thread", params: { botId: "studio" } });
  expect(fake.rpc).not.toHaveBeenCalled();
});
it("starts on tap, posts no credentials in the body, and routes without a screen token", async () => {
  fake.fetch.mockResolvedValueOnce({
    ok: true,
    json: async () => ({ botId: "mail", spaceId: "one", leaseId: "held" }),
  });
  await act(async () => root.render(<MailBrowser connected={false} />));
  expect(fake.fetch).not.toHaveBeenCalled();
  await click("브라우저 열기");
  expect(fake.fetch).toHaveBeenCalledWith(
    "https://example.test/ext/moa/naver",
    expect.objectContaining({ method: "POST", body: "{}" }),
    fake.context.apiBase,
  );
  expect(fake.push).toHaveBeenCalledWith({
    pathname: "/computer",
    params: { botId: "mail", name: "네이버 메일", fromMail: "1" },
  });
});
it("releases the original lease when the user switched spaces while waiting", async () => {
  fake.fetch.mockResolvedValueOnce({
    ok: true,
    json: async () => {
      fake.generation = 2;
      return { botId: "mail", spaceId: "one", leaseId: "held" };
    },
  });
  fake.rpc.mockResolvedValueOnce({ ok: true });
  await act(async () => root.render(<MailBrowser connected={false} />));
  await click("브라우저 열기");
  expect(fake.rpc).toHaveBeenCalledWith(
    "computer/release",
    { botId: "mail", leaseId: "held" },
    { requestContext: fake.context },
  );
  expect(fake.push).not.toHaveBeenCalled();
});

it("requires confirmation before setup and opens the verified private chat on acceptance", async () => {
  fake.fetch.mockResolvedValueOnce({
    ok: true,
    json: async () => ({ botId: "mail", spaceId: "one", taskId: "ready" }),
  });
  await act(async () => root.render(<MailBrowser connected={false} />));
  await click("메일 설정 맡기기");
  expect(fake.fetch).not.toHaveBeenCalled();
  await act(async () => fake.alert.mock.calls[0]![2][1].onPress());
  expect(fake.fetch.mock.calls[0]![1].headers["X-Naver-View"]).toBe("setup");
  expect(fake.push).toHaveBeenCalledWith({ pathname: "/thread", params: { botId: "mail" } });
});
it("retries ambiguous sends with the same nonce", async () => {
  fake.fetch.mockRejectedValueOnce(Error()).mockResolvedValueOnce({
    ok: true,
    json: async () => ({ botId: "mail", spaceId: "one", taskId: "ready" }),
  });
  await act(async () => root.render(<MailBrowser connected={false} />));
  await click("예약 준비");
  await click("예약 준비");
  const nonces = fake.fetch.mock.calls.map((c) => c[1].headers["X-Naver-Nonce"]);
  expect(nonces[0]).toMatch(/^[a-f0-9-]{36}$/);
  expect(nonces[1]).toBe(nonces[0]);
  expect(fake.push).toHaveBeenCalledTimes(1);
});
