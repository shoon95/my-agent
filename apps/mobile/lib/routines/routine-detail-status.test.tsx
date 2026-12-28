// @vitest-environment jsdom
import { deferred } from "@rakazo/core/test-async";
import type { ComponentProps, ReactNode } from "react";
import { act, createElement, useEffect } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import RoutineDetail from "../../app/routine";
import type { TextFieldDialog } from "../../components/ui/name-dialog";
import { WebhookKeyForbiddenError } from "./routine-draft";

const state = vi.hoisted(() => ({
  useBotRoutines: vi.fn(),
  saveBotRoutine: vi.fn(),
  removeBotRoutine: vi.fn(),
  saveWatchPrice: vi.fn(),
  back: vi.fn(),
  alert: vi.fn(),
  prompt: vi.fn(),
  platform: { OS: "android" },
  blur: undefined as (() => void) | undefined,
  hardwareBack: undefined as (() => boolean) | undefined,
  params: { botId: "bot-1", routineId: "routine-1", origin: "profile" } as Record<string, string>,
  pause: null as { paused: boolean } | null,
  personal: false,
}));
const element =
  (tag: string) =>
  ({ children }: { children?: ReactNode }) =>
    createElement(tag, null, children);

vi.mock("./routine-store", () => ({
  useBotRoutines: state.useBotRoutines,
  saveBotRoutine: state.saveBotRoutine,
  removeBotRoutine: state.removeBotRoutine,
  setRoutineActive: vi.fn(),
}));
vi.mock("@rakazo/i18n/watch-price", () => ({ priceCheckText: () => "Last check" }));
vi.mock("./watch-price", () => ({ saveWatchPrice: state.saveWatchPrice }));
vi.mock("../settings/personal-server", () => ({ personalServer: () => state.personal }));
vi.mock("../native/native-controls", () => ({ iosAtLeast: () => false }));
vi.mock("../api/api", () => ({
  rpc: vi.fn(),
  captureApiRequestContext: async () => ({}),
  currentApiBase: () => "http://api.test",
  selectedSpaceId: () => "space-1",
}));
vi.mock("../api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("../native/native", () => ({ native: {}, useMobileTokens: () => ({}) }));
vi.mock("./cron", () => ({ cronLabels: () => ({}) }));
vi.mock("../layout/side-insets", () => ({ useSideInsets: () => ({}) }));
vi.mock("../api/user-error", () => ({
  errorText: (cause: unknown, fallback: string) =>
    cause instanceof Error && cause.message ? cause.message : fallback,
}));
vi.mock("./routine", () => ({
  deviceTimeZone: () => "UTC",
  routineTriggerRows: (routine: { webhookEnabled?: boolean; watch?: unknown }) => [
    "Every day at 9:00 AM",
    ...(routine.webhookEnabled ? ["Webhook"] : []),
    ...(routine.watch ? ["Price"] : []),
  ],
  routineWebTriggers: (routine: { webhookEnabled?: boolean; messageProvider?: string | null }) => [
    ...(routine.webhookEnabled ? [{ key: "webhookEnabled", label: "Webhook" }] : []),
    ...(routine.messageProvider ? [{ key: "messageProvider", label: "Chat" }] : []),
  ],
}));
vi.mock("../../components/settings/settings-group", () => ({
  SettingsGroup: ({ children, footer }: { children?: ReactNode; footer?: string }) =>
    createElement("div", null, children, footer),
  SettingsLabel: ({ children }: { children?: ReactNode }) => createElement("span", null, children),
  SettingsInputRow: ({
    value,
    onChangeText,
    accessibilityLabel,
  }: {
    value: string;
    onChangeText: (text: string) => void;
    accessibilityLabel: string;
  }) =>
    createElement("input", {
      value,
      "aria-label": accessibilityLabel,
      onChange: (event: { target: HTMLInputElement }) => onChangeText(event.target.value),
    }),
  SettingsRow: ({
    title,
    detail,
    value,
    onPress,
    trailing,
  }: {
    title: string;
    detail?: string;
    value?: string;
    onPress?: () => void;
    trailing?: ReactNode;
  }) => [
    createElement("button", { key: "row", type: "button", onClick: onPress }, title, value),
    detail,
    trailing,
  ],
  SettingsSwitch: () => null,
}));
vi.mock("../../components/ui/menu-picker", () => ({
  MenuPickerMenu: ({
    choices,
    onChange,
    children,
  }: {
    choices: Array<{ key: string; label: string }>;
    onChange: (key: string) => void;
    children?: ReactNode;
  }) => [
    children,
    ...choices.map((choice) =>
      createElement(
        "button",
        { key: choice.key, type: "button", onClick: () => onChange(choice.key) },
        choice.label,
      ),
    ),
  ],
}));
vi.mock("../../components/ui/name-dialog", () => ({
  TextFieldDialog: ({ onSubmit: save, ...props }: ComponentProps<typeof TextFieldDialog>) => [
    `${props.label}: ${props.value}. ${props.error ?? ""}`,
    createElement("button", { key: 1, type: "button", onClick: () => save("45000") }, "Save price"),
    createElement("button", { key: 2, type: "button", onClick: props.onClose }, "Close price"),
  ],
}));
vi.mock("../../components/thread/routine-event-row", () => ({
  WebhookKeyButton: () => createElement("span", null, "Show webhook key"),
}));
vi.mock("../../components/ui/growing-text-input", () => ({
  GrowingTextInput: (props: {
    label: string;
    value: string;
    onChangeText: (text: string) => void;
  }) =>
    createElement("textarea", {
      "aria-label": props.label,
      value: props.value,
      onInput: (event: { currentTarget: HTMLTextAreaElement }) =>
        props.onChangeText(event.currentTarget.value),
      onChange: () => {},
    }),
}));
vi.mock("../../components/routines/routine-end-date", () => ({ RoutineEndDate: () => null }));
vi.mock("../../components/routines/routines-pause", () => ({
  useRoutinePause: () => state.pause,
  RoutinesPause: () => "All paused",
}));
vi.mock("../../components/routines/routine-email-trigger", () => ({
  RoutineEmailTrigger: () => null,
}));
vi.mock("../../components/bots/bot-email", () => ({
  useBotEmail: () => ({ address: null, ownerDomain: "", setAddress: () => undefined }),
  useBotEmailRows: () => [],
}));
vi.mock("../../components/routines/routine-schedule-editor", () => ({
  RoutineScheduleEditor: () => null,
}));
vi.mock("../../components/native/glass-icon-button", () => ({ GlassIconButton: () => null }));
vi.mock("../../components/native/native-action-button", () => ({
  NativeActionButton: ({
    label,
    disabled,
    onPress,
  }: {
    label: string;
    disabled?: boolean;
    onPress: () => void;
  }) => createElement("button", { type: "button", disabled, onClick: onPress }, label),
}));
vi.mock("../../components/routines/routine-run-history", () => ({ RoutineRunHistory: () => null }));
vi.mock("expo-router", () => ({
  Stack: {
    Screen: ({ options }: { options?: { headerRight?: () => ReactNode } }) =>
      options?.headerRight?.() ?? null,
  },
  useLocalSearchParams: () => state.params,
  // Screen reads refetch on focus too; only the effect that cleans up on blur is kept.
  useFocusEffect: (effect: () => (() => void) | undefined) =>
    useEffect(() => {
      const blur = effect();
      if (blur) state.blur = blur;
      return blur;
    }, [effect]),
  useRouter: () => ({ push: vi.fn(), back: state.back }),
}));
vi.mock("react-native", () => ({
  ActivityIndicator: () => null,
  Alert: { alert: state.alert, prompt: state.prompt },
  AppState: { currentState: "active", addEventListener: () => ({ remove: vi.fn() }) },
  BackHandler: {
    addEventListener: (_: string, handler: () => boolean) => {
      state.hardwareBack = handler;
      return { remove: vi.fn() };
    },
  },
  Platform: state.platform,
  ScrollView: (props: { children?: ReactNode }) => element("div")(props),
  View: (props: { children?: ReactNode }) => element("div")(props),
  Text: (props: { children?: ReactNode }) => element("span")(props),
}));

let root: Root;
let container: HTMLDivElement;
const routine = {
  id: "routine-1",
  name: "Report",
  prompt: "Prepare the report.",
  crons: ["0 9 * * *"],
  active: true,
  nextRunAt: "2026-11-05T09:00:00.000Z",
  scheduleDelayed: true,
  eventFilters: {},
};

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.back.mockReset();
  state.alert.mockReset();
  state.removeBotRoutine.mockReset();
  state.saveBotRoutine.mockReset().mockImplementation(async () => routine);
  state.params = { botId: "bot-1", routineId: "routine-1", origin: "profile" };
  state.pause = null;
  state.personal = false;
  state.platform.OS = "android";
  state.useBotRoutines
    .mockReset()
    .mockReturnValue({ routines: [routine], failedSinceShown: false });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(createElement(RoutineDetail)));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("refreshes recovered and newly delayed status while the detail stays open", async () => {
  expect(container.textContent).toContain("Schedule delayed");
  state.useBotRoutines.mockReturnValue({ routines: [{ ...routine, scheduleDelayed: false }] });
  await act(async () => root.render(createElement(RoutineDetail)));
  expect(container.textContent).not.toContain("Schedule delayed");
  state.useBotRoutines.mockReturnValue({ routines: [routine] });
  await act(async () => root.render(createElement(RoutineDetail)));
  expect(container.textContent).toContain("Schedule delayed");
});

it("shows another member's routine with its owner and a copy in place of the editor", async () => {
  state.useBotRoutines.mockReturnValue({
    routines: [{ ...routine, editable: false, runsAs: { name: "Dana", isViewer: false } }],
  });
  await act(async () => root.render(createElement(RoutineDetail)));
  expect(container.textContent).toContain("Prepare the report.");
  expect(container.textContent).toContain("OwnerDana");
  expect(container.textContent).toContain("Make a copy");
  expect(container.textContent).not.toContain("Edit routine");
});

it("says the person's routines are paused in place of a next run, on their own only", async () => {
  state.pause = { paused: true };
  await act(async () => root.render(createElement(RoutineDetail)));
  expect(container.textContent).toContain("All paused");
  expect(container.textContent).not.toContain("Next run");
  state.useBotRoutines.mockReturnValue({
    routines: [{ ...routine, runsAs: { name: "Dana", isViewer: false } }],
  });
  await act(async () => root.render(createElement(RoutineDetail)));
  expect(container.textContent).not.toContain("All paused");
  expect(container.textContent).toContain("Next run");
});

it("names no owner on the viewer's own routine", async () => {
  state.useBotRoutines.mockReturnValue({
    routines: [{ ...routine, editable: true, runsAs: { name: "Riley", isViewer: true } }],
  });
  await act(async () => root.render(createElement(RoutineDetail)));
  expect(container.textContent).not.toContain("Owner");
  expect(container.textContent).toContain("Edit routine");
});

it("uses the shared routine store with focus-scoped polling enabled", () => {
  expect(state.useBotRoutines).toHaveBeenCalledWith("bot-1");
});

async function press(label: string) {
  const button = [...container.querySelectorAll("button")].find(
    (node) => node.textContent === label,
  );
  expect(button).toBeDefined();
  await act(async () => button?.click());
}

it("adds a webhook, makes the bot's key on save, then saves the trigger", async () => {
  await press("Edit routine");
  await press("Webhook");
  expect(container.textContent).toContain("Remove Webhook");
  await press("Save");
  expect(state.saveBotRoutine).toHaveBeenCalledWith(
    "bot-1",
    { update: { routineId: "routine-1", webhookEnabled: true } },
    { addsWebhook: true },
  );
});

it("confirms before removing a chat app whose message filter would go with it", async () => {
  const chatted = {
    ...routine,
    messageProvider: "slack",
    eventFilters: { chat: { contains: ["invoice"] } },
  };
  state.useBotRoutines.mockReturnValue({ routines: [chatted] });
  state.saveBotRoutine.mockImplementation(async () => chatted);
  await press("Edit routine");
  await press("Remove Chat");
  expect(container.textContent).toContain("Remove Chat");
  const [title, , buttons] = state.alert.mock.calls.at(-1) as [
    string,
    string,
    Array<{ text: string; onPress?: () => void }>,
  ];
  expect(title).toBe("Remove Chat?");
  await act(async () => buttons.find((button) => button.text === "Remove")?.onPress?.());
  expect(container.textContent).not.toContain("Remove Chat");
  await press("Save");
  expect(state.saveBotRoutine).toHaveBeenCalledWith(
    "bot-1",
    { update: { routineId: "routine-1", messageProvider: null } },
    { addsWebhook: false },
  );
});

it("turns Use my computer off when a webhook is added, revoking its approval", async () => {
  const approved = { ...routine, useComputer: true };
  state.useBotRoutines.mockReturnValue({ routines: [approved] });
  await act(async () => root.render(createElement(RoutineDetail)));
  await press("Edit routine");
  await press("Webhook");
  await press("Save");
  expect(state.saveBotRoutine).toHaveBeenCalledWith(
    "bot-1",
    { update: { routineId: "routine-1", webhookEnabled: true, useComputer: false } },
    { addsWebhook: true },
  );
});

it("says only the bot's creator can make its key when key provisioning is refused", async () => {
  state.saveBotRoutine.mockRejectedValue(new WebhookKeyForbiddenError());
  await press("Edit routine");
  await press("Webhook");
  await press("Save");
  expect(container.textContent).toContain("Only the bot's creator can set its webhook key.");
});

it("shows the routine error instead of the webhook key message when routine save is refused", async () => {
  state.saveBotRoutine.mockRejectedValue(
    Object.assign(new Error("Only the bot creator can enable webhook triggers."), {
      code: "FORBIDDEN",
    }),
  );
  await press("Edit routine");
  await press("Webhook");
  await press("Save");
  expect(container.textContent).toContain("Only the bot creator can enable webhook triggers.");
  expect(container.textContent).not.toContain("Only the bot's creator can set its webhook key.");
});

it("offers the webhook key on another member's routine, for the bot's creator", async () => {
  state.useBotRoutines.mockReturnValue({
    routines: [{ ...routine, webhookEnabled: true, editable: false }],
  });
  await act(async () => root.render(createElement(RoutineDetail)));
  expect(container.textContent).toContain("Show webhook key");
});

const priced = { ...routine, watch: { maxPrice: { amount: 50_000, currency: "krw" } } };
const show = async (row: object) => {
  state.useBotRoutines.mockReturnValue({ routines: [row] });
  await act(async () => root.render(createElement(RoutineDetail)));
};

it("saves a watch's new price once for two taps, and says why when it fails", async () => {
  await show(priced);
  expect(container.textContent).toContain("PriceLast check");
  await press("Price");
  expect(container.textContent).toContain("Amount (KRW): 50000.");
  const held = deferred();
  state.saveWatchPrice.mockReset().mockReturnValueOnce(held.promise).mockResolvedValue(undefined);
  await press("Save price");
  await press("Save price");
  await press("Close price");
  expect(container.textContent).not.toContain("Amount (KRW)");
  const sent = ["bot-1", { shown: priced, text: "45000" }, expect.any(Function)];
  expect(state.saveWatchPrice.mock.calls).toEqual([sent]);
  // The price can be gone by then, and its row with it.
  await show(routine);
  await act(async () => held.reject(new Error("It changed")));
  expect(container.textContent).not.toContain("Price");
  expect(container.textContent).toContain("Amount (KRW): 45000. It changed");
  await press("Save price");
  expect(container.textContent).not.toContain("Amount (KRW)");
});

it("asks again on iOS with the price typed and why it was not saved", async () => {
  state.platform.OS = "ios";
  await show(priced);
  await press("Price");
  state.saveWatchPrice.mockReset().mockRejectedValue(new Error("It changed"));
  await act(async () => state.prompt.mock.lastCall?.[2][1].onPress("45000"));
  expect(state.saveWatchPrice.mock.lastCall?.[1]).toEqual({ shown: priced, text: "45000" });
  const [title, problem, , , typed] = state.prompt.mock.lastCall ?? [];
  expect([title, problem, typed]).toEqual(["Price", "It changed", "45000"]);
});

it("shows the price of another member's watch without a way to change it", async () => {
  await show({ ...priced, editable: false });
  await press("Price");
  expect(container.textContent).not.toContain("Amount");
});

async function startDelete() {
  const held = deferred();
  state.removeBotRoutine.mockReturnValue(held.promise);
  await press("Edit routine");
  await press("Delete routine");
  await act(async () =>
    state.alert.mock.calls
      .at(-1)?.[2]
      .find((button: { text: string }) => button.text === "Delete")
      .onPress(),
  );
  return held.resolve;
}

it("goes back when deletion finishes in the original detail", async () => {
  const resolve = await startDelete();
  await act(async () => resolve());
  expect(state.back).toHaveBeenCalledTimes(1);
});

it("does not navigate after the detail loses focus", async () => {
  const resolve = await startDelete();
  act(() => state.blur?.());
  await act(async () => resolve());
  expect(state.back).not.toHaveBeenCalled();
});

it("does not navigate after leaving the detail", async () => {
  const resolve = await startDelete();
  await act(async () => root.render(null));
  await act(async () => resolve());
  expect(state.back).not.toHaveBeenCalled();
});

it("does not navigate a different routine after its params change", async () => {
  const resolve = await startDelete();
  state.params = { ...state.params, routineId: "routine-2" };
  await act(async () => root.render(createElement(RoutineDetail)));
  await act(async () => resolve());
  expect(state.back).not.toHaveBeenCalled();
});

it("does not pop the list after Cancel and Back while deletion is pending", async () => {
  const resolve = await startDelete();
  act(() => state.hardwareBack?.());
  expect(container.textContent).toContain("Edit routine");
  await act(async () => root.render(null));
  await act(async () => resolve());
  expect(state.back).not.toHaveBeenCalled();
});

it("still leaves the detail when the store removes the editor before completion", async () => {
  const resolve = await startDelete();
  state.useBotRoutines.mockReturnValue({ routines: [], readSinceShown: true });
  await act(async () => root.render(createElement(RoutineDetail)));
  await act(async () => resolve());
  expect(state.back).toHaveBeenCalledTimes(1);
});

describe("suggestions for a new routine", () => {
  const starter = "Start from a suggestion";
  const nameField = () => container.querySelector<HTMLInputElement>('input[aria-label="Name"]')!;
  async function open(params: Record<string, string>) {
    state.params = { botId: "bot-1", origin: "profile", ...params };
    await act(async () => root.render(createElement(RoutineDetail, { key: "new" })));
  }
  async function typeName(name: string) {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setValue.call(nameField(), name);
      nameField().dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  it("fills in the form with the picked one and creates nothing until Save", async () => {
    await open({});
    await press(starter);
    await press("Shopping list");
    expect(nameField().value).toBe("Shopping list");
    expect(container.textContent).not.toContain(starter);
    expect(state.saveBotRoutine).not.toHaveBeenCalled();
    await press("Save");
    expect(state.saveBotRoutine).toHaveBeenCalledWith(
      "bot-1",
      { create: expect.objectContaining({ name: "Shopping list", crons: ["0 18 * * 1"] }) },
      { addsWebhook: false },
    );
  });

  it("opens already filled in with the one picked on the list", async () => {
    await open({ suggestion: "week" });
    expect(nameField().value).toBe("The week ahead");
    expect(container.textContent).not.toContain(starter);
  });

  it("offers none once something is written, and again when the form is empty", async () => {
    await open({});
    await typeName("Mine");
    expect(container.textContent).not.toContain(starter);
    await typeName("");
    expect(container.textContent).toContain(starter);
  });

  it("offers none on a copy or on a routine that exists", async () => {
    await open({ copyOf: "routine-1" });
    expect(nameField().value).toBe("Report (copy)");
    expect(container.textContent).not.toContain(starter);
    await open({ routineId: "routine-1" });
    await press("Edit routine");
    expect(container.textContent).not.toContain(starter);
  });

  it("개인용은 매일 오전 9시로 시작하고, 웹훅은 고급 설정을 펼쳐야 고를 수 있다", async () => {
    state.personal = true;
    await open({});
    expect(container.textContent).toContain(starter);
    expect(container.textContent).not.toContain("Webhook");
    await press("Advanced");
    expect(container.textContent).toContain("Webhook");
    expect(container.textContent).not.toContain("Advanced");

    await typeName("Mine");
    await press("Save");
    // 무엇을 할지는 아직 비어 있어, 시각이 아니라 할 일을 써 달라고 한다.
    expect(container.textContent).toContain("Write what this routine should do.");

    const instruction = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Instruction"]',
    )!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      setValue.call(instruction, "Tell me the weather");
      instruction.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press("Save");
    expect(state.saveBotRoutine).toHaveBeenCalledWith(
      "bot-1",
      { create: expect.objectContaining({ name: "Mine", crons: ["0 9 * * *"] }) },
      { addsWebhook: false },
    );
  });

  it("펼쳐도 나올 것이 없는 한 번짜리에는 고급 설정을 보이지 않는다", async () => {
    state.personal = true;
    const once = { ...routine, crons: ["@once"] };
    for (const [saved, shown] of [
      [once, true],
      [{ ...once, rememberItems: true }, false],
      [{ ...once, useComputer: true }, false],
    ] as const) {
      await act(async () => root.render(null));
      state.useBotRoutines.mockReturnValue({ routines: [saved], failedSinceShown: false });
      await open({ routineId: "routine-1" });
      await press("Edit routine");
      expect(container.textContent?.includes("Advanced")).toBe(shown);
    }
  });
});
