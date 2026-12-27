// @vitest-environment jsdom
import { router } from "expo-router";
import type { ReactNode } from "react";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import type { PressableProps } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import MainBotSettings from "../../app/(settings)/main-bot/index";
import {
  mailReviewPrompt,
  singleAccountMailReviewPrompt,
} from "../../lib/integrations/mail-review.prompt";
import { mailReviewName } from "../../lib/integrations/mail-reviews";
import { queryClient } from "../../lib/query/query";
import { GoogleConnections } from "./GoogleConnections";
import { MiniApps } from "./MiniApps";
import { TalkBar } from "./TalkBar";

const fake = vi.hoisted(() => ({
  rpc: vi.fn(),
  pages: vi.fn(() => ({ listed: { status: "ready", items: [] }, refresh: vi.fn() })),
  alert: vi.fn(),
}));
vi.mock("react-native", () => {
  const View = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    ActivityIndicator: () => null,
    Alert: { alert: fake.alert },
    Platform: { OS: "android" },
    Pressable: ({ accessibilityState, children, disabled, onPress }: PressableProps) => (
      <button
        type="button"
        data-checked={accessibilityState?.checked}
        disabled={disabled ?? false}
        onClick={onPress as () => void}
      >
        {children as ReactNode}
      </button>
    ),
    ScrollView: View,
    StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
    Text: View,
    TextInput: () => null,
    useWindowDimensions: () => ({ fontScale: 1 }),
    View,
  };
});
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../lib/layout/side-insets", () => ({ useSideInsets: () => ({}) }));
vi.mock("../../lib/appearance/appearance", () => ({ mobileTokens: () => ({}) }));
vi.mock("../../lib/native/native", () => ({
  native: {},
  useMobileTokens: () => ({}),
  useResolvedAppearance: () => "dark",
  useThemedStyles: (factory: () => unknown) => factory(),
}));
vi.mock("../../lib/platform/app-foreground", () => ({ useAppForeground: () => true }));
vi.mock("../../lib/api/api", () => ({
  captureApiRequestContext: async (spaceId = "home") => ({
    apiBase: "https://rakazo.test",
    sessionGeneration: 1,
    headers: { "x-rakazo-space-id": spaceId },
  }),
  currentApiBase: () => "https://rakazo.test",
  selectedSpaceId: () => "home",
  rpc: fake.rpc,
}));
vi.mock("../../lib/api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("../../lib/integrations/mcp-oauth", () => ({}));
vi.mock("../../lib/messages/message-action-sheet", () => ({ presentMessageActionSheet: vi.fn() }));
vi.mock("../../lib/pages/use-paged-pages", () => ({ usePagedPages: fake.pages }));
vi.mock("../bots/ask-bot-button", () => ({ AskBotButton: () => null }));
vi.mock("../../lib/composer/composer-draft", () => ({}));
vi.mock("../bots/bot-avatar", () => ({ BotAvatar: () => null }));
vi.mock("../integrations/plugin-icon", () => ({ PluginIcon: () => null }));
vi.mock("../ui/row-accessories", () => ({
  Chevron: () => null,
  Checkmark: () => null,
}));
vi.mock("../native/native-symbol", () => ({ NativeSymbol: () => null }));
vi.mock("../native/native-action-button", () => ({
  NativeActionButton: (props: { label: string; disabled?: boolean; onPress: () => void }) => (
    <button type="button" disabled={props.disabled} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));

const bot = (id: string, name: string, spaceId = "home") => {
  return { id, name, spaceId, color: "blue", status: "idle" };
};
type Bot = ReturnType<typeof bot>;
let spaces: { id: string; name: string; shared?: boolean; paused?: boolean; bots: Bot[] }[];
/** Absent on a server from before the choice. */
let me: { userId: string; spaceId: string; mainBotId?: string | null };
/** The bots whose mail and schedule check is on, for me and for another member of their Space. */
let reviewing: Set<string>;
let theirs: Set<string>;
/** The accounts connected in Work. Every other Space has only the first. */
let accounts: string[];
let prompt: string;
let root: Root;
let host: HTMLElement;

const Gmail = () => <GoogleConnections service="gmail" />;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  me = { userId: "me", spaceId: "home", mainBotId: null };
  spaces = [{ id: "home", name: "Home", bots: [bot("helper", "Helper"), bot("mine", "Chief")] }];
  reviewing = new Set();
  theirs = new Set();
  accounts = ["Gmail"];
  prompt = mailReviewPrompt;
  fake.pages.mockClear();
  fake.alert.mockClear();
  fake.rpc.mockReset();
  fake.rpc.mockImplementation(async (proc: string, input, options) => {
    const space = options.requestContext.headers["x-rakazo-space-id"];
    const check = { name: mailReviewName, prompt, active: true };
    const runs = (isViewer: boolean) => ({ ...check, runsAs: { name: "Member", isViewer } });
    const review = (botId: string) => [
      ...(theirs.has(botId) ? [{ id: `no-${botId}`, ...runs(false) }] : []),
      ...(reviewing.has(botId) ? [{ id: `on-${botId}`, ...runs(true) }] : []),
    ];
    const here = spaces.find(({ id }) => id === space)!;
    if (proc === "me") return me;
    if (proc === "preferences/update") return Object.assign(me, input);
    if (proc === "spaces/list") return { spaces };
    if (proc === "bots/list") return here.bots;
    if (proc === "routines/list") return review(input.botId);
    if (proc === "routines/listForMentions") {
      if (here.paused) throw new Error("paused");
      return input.botIds.map((botId: string) => ({ botId, routines: review(botId) }));
    }
    if (proc === "routines/create") return reviewing.add(input.botId);
    if (proc === "routines/update") {
      const [whose, botId] = input.routineId.split("-");
      return (whose === "on" ? reviewing : theirs).delete(botId);
    }
    if (proc === "mcp/servers/list") {
      const endpoint = "https://gmailmcp.googleapis.com/mcp/v1";
      const connected = { endpoint, enabled: true, oauthStatus: "connected", createdAt: "" };
      const here = space === "work" ? accounts : accounts.slice(0, 1);
      return here.map((name) => ({ id: name, slug: name, name, ...connected }));
    }
    throw new Error(proc);
  });
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  queryClient.clear();
  vi.unstubAllGlobals();
});

function failing(broken: string) {
  const answer = fake.rpc.getMockImplementation()!;
  fake.rpc.mockImplementation(async (proc: string, ...rest) => {
    if (proc === broken) throw new Error("offline");
    return answer(proc, ...rest);
  });
}
/** One read can start another once it is on screen, so wait until several renders start none. */
const settled = async () => {
  for (let quiet = 0; quiet < 4; ) {
    await act(() => new Promise((resolve) => setTimeout(resolve, 2)));
    quiet = queryClient.isFetching() ? 0 : quiet + 1;
  }
};
const open = async (screen: () => ReactNode) => {
  await act(async () => root.render(createElement(screen)));
  await settled();
};
const button = (label: string) =>
  [...host.querySelectorAll("button")].find(({ textContent }) => textContent === label);
const press = async (label: string) => {
  await act(async () => button(label)!.click());
  await settled();
};
const checked = () => host.querySelector('[data-checked="true"]')?.textContent;

it.each([
  ["the bot chosen, though its name is not Chief", "비서", "mine", "mine"],
  ["Chief until one is chosen", "Chief", null, "mine"],
  ["Chief on a server without the choice", "Chief", undefined, "mine"],
])("mail check and mini apps use %s", async (_case, name, mainBotId, expected) => {
  spaces[0]!.bots[1]!.name = name;
  me.mainBotId = mainBotId;
  await open(Gmail);
  expect(host.textContent).toContain(`결과는 ${name}의 대화에 남고`);
  expect(button("하루 네 번 확인하기")?.disabled).toBe(false);
  await open(MiniApps);
  expect(fake.pages).toHaveBeenLastCalledWith({ botId: expected });
});

it.each([
  ["the bot chosen, in another Space", "far", "far", "work"],
  ["Chief until one is chosen", null, "mine", "home"],
])("the bar on Today opens the chat of %s", async (_case, mainBotId, botId, spaceId) => {
  spaces.push({ id: "work", name: "Work", bots: [bot("far", "비서", "work")] });
  me.mainBotId = mainBotId;
  await open(TalkBar);
  await press("비서에게 말하기");
  const params = expect.objectContaining({ botId, spaceId });
  expect(router.push).toHaveBeenCalledWith({ pathname: "/thread", params });
});

it("the bar on Today opens the only bot, and is absent when none is known to be mine", async () => {
  spaces[0]!.bots = [bot("only", "비서")];
  await open(TalkBar);
  expect(button("비서에게 말하기")).toBeDefined();
  spaces = [{ id: "home", name: "Home", bots: [bot("only", "비서"), bot("other", "Other")] }];
  await act(() => queryClient.refetchQueries());
  await settled();
  expect(button("비서에게 말하기")).toBeUndefined();
});

it("checks nobody while the only bot is not Chief, and saves it when tapped", async () => {
  spaces[0]!.bots = [bot("only", "비서")];
  await open(Gmail);
  expect(host.textContent).toContain("결과는 비서의 대화에 남고");
  await open(MiniApps);
  expect(fake.pages).toHaveBeenLastCalledWith({ botId: "only" });

  await open(MainBotSettings);
  expect(checked()).toBeUndefined();
  expect(host.textContent).toContain("Choose a bot to look after your mail and schedule");
  await press("비서");
  expect(me.mainBotId).toBe("only");
  expect(checked()).toBe("비서");
  expect(host.textContent).toContain("This bot looks after your mail and schedule.");
});

it("checks the Chief of a Space nobody else is in, wherever it is", async () => {
  spaces[0]!.shared = true;
  await open(MainBotSettings);
  expect(checked()).toBeUndefined();
  spaces.push({ id: "alone", name: "Alone", bots: [bot("own", "Chief", "alone")] });
  await act(() => queryClient.refetchQueries());
  await settled();
  expect(checked()).toBe("Chief");
  expect(host.querySelectorAll('[data-checked="true"]')).toHaveLength(1);
});

it("keeps the check on the earlier bot, and offers it to the new one only once that is off", async () => {
  me.mainBotId = "helper";
  reviewing = new Set(["mine"]);
  await open(Gmail);
  expect(host.textContent).toContain("결과는 Chief의 대화에 남고");
  expect(host.textContent).toContain("다른 비서에게 맡기려면 먼저 꺼 주세요");
  expect(button("하루 네 번 확인하기")).toBeUndefined();

  await press("자동 확인 끄기");
  expect(host.textContent).toContain("결과는 Helper의 대화에 남고");
  expect(host.textContent).not.toContain("먼저 꺼 주세요");
  expect(button("하루 네 번 확인하기")?.disabled).toBe(false);
});

it("finds a check running in another Space, and turns it off there", async () => {
  spaces.push({ id: "work", name: "Work", bots: [bot("old", "Chief", "work")] });
  spaces.push({ id: "closed", name: "Closed", paused: true, bots: [bot("x", "X", "closed")] });
  me.mainBotId = "helper";
  reviewing = new Set(["old", "helper"]);
  await open(Gmail);
  // Two bots run it, so both can be turned off.
  expect(host.textContent!.match(/자동 확인 끄기/g)).toHaveLength(2);
  reviewing.delete("helper");
  await act(() => queryClient.refetchQueries());
  await settled();
  await press("자동 확인 끄기");
  const [, , sent] = fake.rpc.mock.calls.find(([proc]) => proc === "routines/update")!;
  expect(sent.requestContext.headers["x-rakazo-space-id"]).toBe("work");
  expect(button("하루 네 번 확인하기")?.disabled).toBe(false);
});

it("has a check in another Space read every account once there are two", async () => {
  spaces.push({ id: "work", name: "Work", bots: [bot("old", "Chief", "work")] });
  reviewing = new Set(["old"]);
  accounts = ["Gmail", "Gmail (Work)"];
  prompt = singleAccountMailReviewPrompt;
  await open(Gmail);
  const [, input, sent] = fake.rpc.mock.calls.find(([proc]) => proc === "routines/update")!;
  expect(input).toEqual({ routineId: "on-old", prompt: mailReviewPrompt });
  expect(sent.requestContext.headers["x-rakazo-space-id"]).toBe("work");
});

it.each([
  ["the bot chosen", "assistant"],
  ["Chief, with none chosen", null],
])("asks nobody to turn off the check of %s from another Space", async (_case, mainBotId) => {
  const name = mainBotId ? "비서" : "Chief";
  spaces[0]!.bots = [bot("helper", "Helper"), bot("other", "Other")];
  spaces.push({ id: "work", name: "Work", bots: [bot("assistant", name, "work")] });
  me.mainBotId = mainBotId;
  reviewing = new Set(["assistant"]);
  await open(Gmail);
  expect(host.textContent).toContain(`결과는 ${name}의 대화에 남고`);
  expect(button("자동 확인 끄기")?.disabled).toBe(false);
  expect(host.textContent).not.toContain("먼저 꺼 주세요");
});

it("says the bot chosen cannot be shown, as in another organization, whose Spaces are not listed", async () => {
  me.mainBotId = "far";
  await open(MainBotSettings);
  expect(checked()).toBeUndefined();
  expect(host.textContent).toContain("Your assistant can't be shown here.");
  await press("Chief");
  expect(checked()).toBe("Chief");
});

it("counts only my own check, even on a bot that runs another member's", async () => {
  spaces.push({ id: "team", name: "Team", shared: true, bots: [bot("crew", "Crew", "team")] });
  theirs = new Set(["mine", "crew"]);
  await open(Gmail);
  expect(host.textContent).toContain("결과는 Chief의 대화에 남고");
  expect(host.textContent).not.toContain("Crew");
  expect(button("하루 네 번 확인하기")?.disabled).toBe(false);
  await open(MainBotSettings);
  expect(host.textContent).not.toContain("still runs");
  // Theirs is on for the same bot, and mine still starts.
  await open(Gmail);
  await press("하루 네 번 확인하기");
  await act(async () => fake.alert.mock.lastCall![2][1].onPress());
  await settled();
  expect([...reviewing]).toEqual(["mine"]);

  reviewing = new Set(["crew"]);
  await open(MainBotSettings);
  await act(() => queryClient.refetchQueries());
  await settled();
  expect(host.textContent!.match(/still runs/g)).toHaveLength(1);
  await open(Gmail);
  await press("자동 확인 끄기");
  expect([reviewing.size, theirs.size]).toEqual([0, 2]);
  expect(button("하루 네 번 확인하기")?.disabled).toBe(false);
});

it("does not start a check while another Space's cannot be read", async () => {
  failing("routines/listForMentions");
  await open(Gmail);
  expect(button("하루 네 번 확인하기")?.disabled).toBe(true);
  expect(host.textContent).toContain("자동 실행 상태를 확인할 수 없어요");
});

it("turns off a running check while another Space's cannot be read", async () => {
  reviewing = new Set(["mine"]);
  failing("routines/listForMentions");
  await open(Gmail);
  await press("자동 확인 끄기");
  expect(reviewing.size).toBe(0);
});

it("saves the bot tapped, and says what stays behind and what a shared Space costs", async () => {
  spaces.push({ id: "team", name: "Team", shared: true, bots: [bot("crew", "Crew", "team")] });
  reviewing = new Set(["mine"]);
  await open(MainBotSettings);
  expect(checked()).toBe("Chief");
  expect(host.textContent).not.toContain("still runs");
  expect(host.textContent!.match(/can't use your mail and schedule/g)).toHaveLength(1);

  // Already checked, but only by its name: tapping it keeps it through a new one.
  await press("Chief");
  expect(me.mainBotId).toBe("mine");
  await press("Crew");
  expect(me.mainBotId).toBe("crew");
  expect(checked()).toBe("Crew");
  expect(host.textContent).toContain("Chief still runs your mail and schedule check.");
});

it("keeps the earlier choice when saving fails", async () => {
  failing("preferences/update");
  await open(MainBotSettings);
  await press("Helper");
  expect(fake.alert).toHaveBeenCalledWith("Could not save");
  expect(checked()).toBe("Chief");
});
