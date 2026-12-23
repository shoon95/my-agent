// @vitest-environment jsdom
import type { Bot } from "@rakazo/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient, rpcQuery } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import type { SettingsRow } from "../settings/settings-group";
import { useSpeakingStyleSetting } from "./speaking-style-setting";

const fake = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("../settings/settings-group", () => ({
  SettingsGroup: ({ children }: { children: ReactNode }) => <section>{children}</section>,
  SettingsRow: (props: Parameters<typeof SettingsRow>[0]) => (
    <button
      type="button"
      data-checked={props.accessibilityState?.checked && !!props.trailing}
      disabled={props.disabled ?? false}
      onClick={() => props.onPress?.({} as never)}
    >
      {`${props.title}: ${props.detail}`}
    </button>
  ),
}));
vi.mock("../ui/row-accessories", () => ({ Checkmark: () => null }));
vi.mock("../../lib/notifications/live-notifications", () => ({}));
vi.mock("../../lib/platform/app-foreground", () => ({ useAppForeground: () => true }));
vi.mock("../../lib/api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("../../lib/api/api", () => ({
  captureApiRequestContext: async () => ({
    apiBase: "https://rakazo.test",
    sessionGeneration: 1,
    headers: { "x-rakazo-space-id": "home" },
  }),
  currentApiBase: () => "https://rakazo.test",
  selectedSpaceId: () => "home",
  rpc: fake.rpc,
}));

let bot: Partial<Bot>;
let root: Root;

function Settings() {
  const saved = useScreenQuery(rpcQuery("bots/get", { botId: "bot" })).data ?? null;
  return useSpeakingStyleSetting("bot", saved, () => undefined).rows;
}
const settled = async () => {
  for (let quiet = 0; quiet < 4; ) {
    await act(() => new Promise((resolve) => setTimeout(resolve, 2)));
    quiet = queryClient.isFetching() ? 0 : quiet + 1;
  }
};
const open = async (fields: Partial<Bot>) => {
  bot = { id: "bot", canEdit: true, ...fields };
  await act(async () => root.render(<Settings />));
  await settled();
};
const rows = () => [...document.querySelectorAll("button")];
const checked = () => document.querySelector('[data-checked="true"]')?.textContent?.split(":")[0];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  queryClient.clear();
  fake.rpc.mockReset().mockImplementation(async (proc: string, input) => {
    if (proc === "bots/update") bot = { ...bot, ...input };
    return { ...bot };
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

it("shows an answer in each style and saves only the tapped one's name", async () => {
  await open({ speakingStyle: "default" });
  expect(rows().map(({ textContent }) => textContent)).toEqual([
    expect.stringMatching(/^Default: Suits its instructions .* tomorrow at 3 PM/),
    expect.stringMatching(/^Polite: .*Would you like me to remind you/),
    expect.stringMatching(/^Casual: .*Want a nudge/),
    expect.stringMatching(/^Brief: Dentist tomorrow, 3 PM\./),
  ]);
  expect(checked()).toBe("Default");
  await act(async () => rows()[2]!.click());
  await settled();
  expect(checked()).toBe("Casual");
  const saves = fake.rpc.mock.calls.filter(([proc]) => proc === "bots/update");
  expect(saves.map(([, input]) => input)).toEqual([{ botId: "bot", speakingStyle: "casual" }]);
});

it("cannot be tapped by someone who may not edit the bot", async () => {
  await open({ speakingStyle: "brief", canEdit: false });
  expect(checked()).toBe("Brief");
  expect(rows().every(({ disabled }) => disabled)).toBe(true);
});

it("is not shown for a server that would drop the choice without an error", async () => {
  await open({});
  expect(rows()).toHaveLength(0);
});
