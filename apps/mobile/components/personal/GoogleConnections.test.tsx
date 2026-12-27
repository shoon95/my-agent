// @vitest-environment jsdom
import type { McpServer } from "@rakazo/contracts";
import { flush } from "@rakazo/core/test-async";
import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import type { ReactNode } from "react";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { Alert } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rpc } from "../../lib/api/api";
import {
  mailReviewPrompt,
  singleAccountMailReviewPrompt,
} from "../../lib/integrations/mail-review.prompt";
import { signInToMcpServer } from "../../lib/integrations/mcp-oauth";
import { queryClient } from "../../lib/query/query";
import { GoogleConnections } from "./GoogleConnections";

vi.mock("react-native", () => ({
  ActivityIndicator: () => null,
  Alert: { alert: vi.fn() },
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  View: ({ children }: { children: ReactNode }) => createElement("div", null, children),
  Text: ({ children }: { children: ReactNode }) => createElement("p", null, children),
  TextInput: (props: {
    accessibilityLabel: string;
    value: string;
    onChangeText: (text: string) => void;
  }) =>
    createElement("input", {
      "aria-label": props.accessibilityLabel,
      value: props.value,
      onChange: (event: { target: { value: string } }) => props.onChangeText(event.target.value),
    }),
}));
vi.mock("../../lib/api/api", () => ({
  rpc: vi.fn(),
  currentApiBase: () => "https://app.example.test",
  selectedSpaceId: () => "space",
  captureApiRequestContext: async () => ({
    apiBase: "https://app.example.test",
    sessionGeneration: 1,
    headers: { "x-rakazo-space-id": "space" },
  }),
}));
vi.mock("../../lib/api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("../../lib/native/native", () => ({ useMobileTokens: () => ({}) }));
vi.mock("../../lib/query/screen-query", () => ({
  useScreenQuery: (read: Parameters<typeof useQuery>[0], options?: { enabled?: boolean }) =>
    useQuery({ ...read, enabled: options?.enabled }, queryClient),
}));
vi.mock("../../lib/integrations/mcp-oauth", () => ({
  signInToMcpServer: vi.fn(async () => "connected"),
  finishMcpSignIn: vi.fn(async () => "connected"),
}));
vi.mock(
  "../settings/settings-group",
  async () => (await import("./settings-rows.test-support")).settingsRows,
);
vi.mock("../integrations/plugin-icon", () => ({ PluginIcon: () => null }));
vi.mock("../native/native-action-button", () => ({
  NativeActionButton: (props: {
    label: string;
    accessibilityLabel?: string;
    disabled?: boolean;
    onPress: () => void;
  }) =>
    createElement(
      "button",
      {
        type: "button",
        "aria-label": props.accessibilityLabel ?? props.label,
        disabled: props.disabled,
        onClick: props.onPress,
      },
      props.label,
    ),
}));

const gmail = (id: string, name: string, more: Partial<McpServer> = {}) => ({
  id,
  spaceId: "space",
  slug: id,
  name,
  description: "",
  transport: "streamable_http",
  endpoint: "https://gmailmcp.googleapis.com/mcp/v1",
  headerKeys: [],
  oauthStatus: "connected",
  oauthClientId: null,
  enabled: true,
  verbatimResults: false,
  createdAt: `2026-12-0${id.length}T00:00:00.000Z`,
  ...more,
});
let servers: ReturnType<typeof gmail>[];
let routines: {
  id: string;
  name: string;
  prompt: string;
  active: boolean;
  editable?: boolean;
}[];
/** 계정을 더할 때 서버가 돌려주는 것. */
let add: (name: string) => ReturnType<typeof gmail>;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  queryClient.clear();
  servers = [];
  routines = [];
  add = (name) => gmail("added", `Gmail (${name})`);
  vi.mocked(rpc).mockImplementation((async (path: string, input: { name?: string }) => {
    if (path === "mcp/servers/list") return servers;
    if (path === "me") return { userId: "me", spaceId: "space", mainBotId: null };
    if (path === "bots/list") return [{ id: "bot", name: "비서" }];
    if (path === "spaces/list") return { spaces: [{ id: "space", bots: [{ id: "bot" }] }] };
    if (path === "routines/list") return routines;
    if (path === "routines/listForMentions") return [{ botId: "bot", routines }];
    if (path === "mcp/servers/addAccount") return add(input.name!);
    return {};
  }) as never);
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function render() {
  await act(async () => root.render(<GoogleConnections service="gmail" />));
  await act(flush);
  // 봇 목록이 온 다음에야 그 봇의 자동 확인을 읽는다.
  await act(flush);
}
const button = (label: string) =>
  host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
async function tap(label: string) {
  await act(async () => button(label)!.click());
  await act(flush);
}
async function type(label: string, text: string) {
  const input = host.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const writes = () =>
  vi
    .mocked(rpc)
    .mock.calls.filter(([path]) => !/^me$|\/list(ForMentions)?$/.test(path))
    .map(([path, input]) => [path, input]);

it("연결한 계정이 없으면 연결만 보이고 계정을 더하는 길은 없다", async () => {
  await render();
  expect(button("Gmail 연결")).not.toBeNull();
  expect(button("Gmail 다른 계정 추가")).toBeNull();
});

it("두 번째 계정을 더하며 두 계정에 이름을 붙이고 바로 로그인한다", async () => {
  servers = [gmail("a", "Gmail")];
  await render();
  await tap("Gmail 다른 계정 추가");
  await type("더할 계정의 이름", "회사");
  expect(button("로그인하고 추가")?.disabled).toBe(true);
  await type("지금 연결된 계정의 이름", "회사");
  expect(host.textContent).toContain("이미 있는 이름이에요");
  await type("지금 연결된 계정의 이름", "me@home.example.test");
  expect(host.textContent).toContain("메일 주소 말고");
  expect(button("로그인하고 추가")?.disabled).toBe(true);
  await type("지금 연결된 계정의 이름", "개인");
  await tap("로그인하고 추가");
  expect(writes()).toMatchObject([
    ["mcp/servers/update", { id: "a", config: { slug: "a", name: "Gmail (개인)" } }],
    ["mcp/servers/addAccount", { id: "a", name: "회사" }],
  ]);
  expect(vi.mocked(signInToMcpServer).mock.calls[0]?.[1]).toBe("added");
  expect(host.textContent).toContain("Gmail (회사) 연결을 마쳤어요.");
});

it("옛 서버가 첫 계정의 이름을 물려주면 더한 계정의 이름을 고치고 로그인한다", async () => {
  servers = [gmail("a", "Gmail (개인)")];
  add = (name) => gmail("added", `Gmail (개인) (${name})`, { accountOfId: "a" });
  await render();
  await tap("Gmail 다른 계정 추가");
  await type("더할 계정의 이름", "회사");
  await tap("로그인하고 추가");
  expect(writes()).toMatchObject([
    ["mcp/servers/addAccount", { id: "a", name: "회사" }],
    ["mcp/servers/update", { id: "added", config: { slug: "added", name: "Gmail (회사)" } }],
  ]);
  expect(vi.mocked(signInToMcpServer).mock.calls[0]?.[1]).toBe("added");
});

it("서버가 이름을 거절하면 구글 계정이 아니라 이름을 바꾸라고 알린다", async () => {
  servers = [gmail("a", "Gmail (개인)")];
  add = () => {
    // 다른 폰에서 먼저 더한 경우. 거절된 뒤 목록을 다시 읽는다.
    servers = [...servers, gmail("bb", "Gmail (회사)", { accountOfId: "a" })];
    throw new Error("An MCP server with that name already exists in one of these spaces.");
  };
  await render();
  await tap("Gmail 다른 계정 추가");
  await type("더할 계정의 이름", "회사");
  await tap("로그인하고 추가");
  expect(host.textContent).toContain("그 이름으로는 계정을 더할 수 없어요");
  expect(host.textContent).not.toContain("테스트에 등록한");
  expect(signInToMcpServer).not.toHaveBeenCalled();
  // 이름만 고쳐 이어서 더할 수 있다.
  add = (name) => gmail("added", `Gmail (${name})`);
  await type("더할 계정의 이름", "동호회");
  await tap("로그인하고 추가");
  expect(host.textContent).toContain("Gmail (동호회) 연결을 마쳤어요.");
});

it("계정마다 이름과 상태를 보여 주고 그 계정만 다시 로그인하거나 관리한다", async () => {
  servers = [
    gmail("bb", "Gmail (회사)", { accountOfId: "a", oauthStatus: "reconnect" }),
    gmail("a", "Gmail"),
  ];
  await render();
  const text = host.textContent!;
  expect(text.indexOf("이름 없는 계정연결됨")).toBeGreaterThan(-1);
  expect(text.indexOf("회사로그인 필요")).toBeGreaterThan(text.indexOf("이름 없는 계정"));
  await tap("Gmail (회사) 로그인");
  expect(vi.mocked(signInToMcpServer).mock.calls[0]?.[1]).toBe("bb");
  await tap("Gmail (회사) 관리");
  expect(router.push).toHaveBeenCalledWith({ pathname: "/mcp-server", params: { id: "bb" } });
});

it("첫 계정을 해제해 혼자 남은 계정도 이름을 지키고 새 계정을 더할 수 있다", async () => {
  servers = [gmail("bb", "Gmail (회사)", { accountOfId: null })];
  await render();
  expect(host.textContent).toContain("회사연결됨");
  await tap("Gmail 다른 계정 추가");
  await type("더할 계정의 이름", "개인");
  await tap("로그인하고 추가");
  expect(writes()).toMatchObject([["mcp/servers/addAccount", { id: "bb", name: "개인" }]]);
});

it("계정이 늘면 켜 둔 하루 네 번 확인을 모든 계정을 보는 문구로 한 번 바꾼다", async () => {
  const saved = { id: "r", name: "메일과 일정 미리 챙기기", active: true };
  routines = [{ ...saved, prompt: singleAccountMailReviewPrompt }];
  servers = [gmail("a", "Gmail")];
  await render();
  expect(button("자동 확인 끄기")).not.toBeNull();
  expect(writes()).toEqual([]);
  servers = [gmail("a", "Gmail"), gmail("bb", "Gmail (회사)", { accountOfId: "a" })];
  await act(async () => void (await queryClient.invalidateQueries()));
  await act(flush);
  expect(writes()).toMatchObject([
    ["routines/update", { routineId: "r", prompt: mailReviewPrompt }],
  ]);
});

it("남이 켠 확인은 내 것으로 세지 않고 문구도 건드리지 않는다", async () => {
  const saved = { id: "r", name: "메일과 일정 미리 챙기기", active: true, editable: false };
  routines = [{ ...saved, prompt: singleAccountMailReviewPrompt }];
  servers = [gmail("a", "Gmail"), gmail("bb", "Gmail (회사)", { accountOfId: "a" })];
  await render();
  expect(button("자동 확인 끄기")).toBeNull();
  expect(button("하루 네 번 확인하기")).not.toBeNull();
  expect(writes()).toEqual([]);
});

it("내가 끌 때는 문구를 보내지 않고, 옛 문구로 다시 켤 때만 바꾼다", async () => {
  const saved = { id: "r", name: "메일과 일정 미리 챙기기", editable: true };
  routines = [{ ...saved, active: true, prompt: mailReviewPrompt }];
  servers = [gmail("a", "Gmail")];
  await render();
  await tap("자동 확인 끄기");
  routines = [{ ...saved, active: false, prompt: singleAccountMailReviewPrompt }];
  await act(async () => void (await queryClient.invalidateQueries()));
  await act(flush);
  vi.mocked(Alert.alert).mockImplementationOnce((_title, _message, choices) =>
    choices?.at(-1)?.onPress?.(),
  );
  await tap("하루 네 번 확인하기");
  expect(writes()).toEqual([
    ["routines/update", { routineId: "r", active: false }],
    ["routines/update", { routineId: "r", active: true, prompt: mailReviewPrompt }],
  ]);
});
