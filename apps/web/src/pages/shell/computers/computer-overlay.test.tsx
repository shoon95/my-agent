// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { Bot, ComputerStatus } from "@rakazo/contracts";
import type { ComponentProps } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@rakazo/ui-web", () => ({
  BotAvatar: () => null,
  Button: ({
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<"button"> & { variant?: string; size?: string }) => (
    <button type="button" {...props} />
  ),
}));
vi.mock("../../../components/computers/SaveScreenshotButton", () => ({
  SaveScreenshotButton: ({ botId }: { botId: string }) => (
    <button type="button" data-testid="save-screenshot" data-bot={botId} />
  ),
}));
vi.mock("../../../components/teach/TeachCaptureOverlay", () => ({
  TeachCaptureOverlay: () => null,
}));
vi.mock("../../../components/teach/TeachComputerOverlay", () => ({
  TeachComputerOverlayControl: () => null,
}));
vi.mock("../../../components/teach/TeachRecordingChrome", () => ({
  TeachRecordingChrome: () => null,
  TeachStopButton: () => null,
}));

import type { RightPanel } from "../use-right-panel";
import { ComputerOverlay } from "./computer-overlay";
import type { ComputerState } from "./use-computer";
import { computerFitsBeside, usePanelInPlaceOfComputer } from "./use-computer-beside";

let container: HTMLDivElement;
let root: Root;

const bot = { id: "bot-1", name: "Ada", color: "ink", status: "idle" } as Bot;

function computer(state: ComputerStatus["state"]): ComputerStatus {
  return {
    botId: "bot-1",
    mode: "team",
    kind: "boat",
    state,
    controlHolder: "none",
    controlBotId: null,
    takeoverRequested: false,
    screenAvailable: false,
    screenWidth: 1280,
    screenHeight: 800,
    homeRevision: null,
    busyBotName: null,
    canUpdate: false,
    terminalAvailable: false,
  };
}

async function render(
  state: ComputerStatus["state"],
  onStart = vi.fn(),
  options: {
    onBesideChange?: (beside: boolean) => void;
    hasControl?: boolean;
    shared?: boolean;
    error?: string;
    ownMachine?: boolean;
  } = {},
) {
  await act(async () => {
    root.render(
      <ComputerOverlay
        bot={bot}
        computer={{
          ...computer(state),
          ...(options.shared ? { shared: true } : {}),
          ...(options.ownMachine ? { runsOnUserMachine: true } : {}),
        }}
        computerViewport={null}
        recordingSkill={null}
        teachBusy={false}
        hasControl={options.hasControl ?? false}
        composerRunning={false}
        stopping={false}
        booting={false}
        sendError={null}
        embeddedScreenUrl={null}
        screenFrameRef={() => undefined}
        computerScreenError={options.error ?? null}
        computerBooting={null}
        onStopTeaching={() => undefined}
        onStopRun={() => undefined}
        onRelease={async () => undefined}
        onTakeControl={() => undefined}
        onStart={onStart}
        onRefreshTeaching={async () => undefined}
        onBesideChange={options.onBesideChange}
        onClose={() => undefined}
      />,
    );
  });
  return onStart;
}

function startButton() {
  return [...container.querySelectorAll("button")].find((button) => button.textContent === "Start");
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  localStorage.clear();
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("offers Start for a stopped computer instead of a bare label", async () => {
  const onStart = await render("stopped");
  expect(container.textContent).toContain("Computer is stopped");
  await act(async () => startButton()?.click());
  expect(onStart).toHaveBeenCalledOnce();
});

it("offers Start for an asleep computer", async () => {
  await render("suspended");
  expect(container.textContent).toContain("Computer is asleep");
  expect(startButton()).toBeDefined();
});

it("says sign-ins are shared while someone in a shared space has control", async () => {
  const note = () => container.querySelector('[data-testid="computer-shared-browser"]');
  await render("running", vi.fn(), { hasControl: true, shared: true });
  expect(note()?.textContent).toBe(
    "Sites you sign in to stay signed in for everyone in this space",
  );
  await render("running", vi.fn(), { hasControl: true });
  expect(note()).toBeNull();
  await render("running", vi.fn(), { shared: true });
  expect(note()).toBeNull();
});

it("offers to save a screenshot of a running computer, whatever its frame is doing", async () => {
  const save = () => container.querySelector<HTMLElement>('[data-testid="save-screenshot"]');
  await render("running");
  expect(save()?.dataset.bot).toBe("bot-1");
  await render("running", vi.fn(), { hasControl: true });
  expect(save()).not.toBeNull();
  await render("running", vi.fn(), { error: "The screen did not respond." });
  expect(save()).not.toBeNull();
  // Nothing to capture on a computer that is not running.
  await render("suspended");
  expect(save()).toBeNull();
  await render("stopped");
  expect(save()).toBeNull();
});

it("offers no screenshot of the user's own machine, which has no screen in the app", async () => {
  await render("running", vi.fn(), { ownMachine: true });
  expect(container.querySelector('[data-testid="save-screenshot"]')).toBeNull();
});

it("sits beside the chat only where both stay readable", () => {
  expect(computerFitsBeside(1392, 312)).toBe(true);
  expect(computerFitsBeside(1391, 312)).toBe(false);
  expect(computerFitsBeside(1280, 64)).toBe(true);
});

it("remembers a computer the user made fill the window", async () => {
  vi.stubGlobal("innerWidth", 1600);
  const onBesideChange = vi.fn();
  const toggle = (name: string) =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
  await render("running", vi.fn(), { onBesideChange });
  expect(onBesideChange).toHaveBeenLastCalledWith(true);
  await act(async () => toggle("Fill the window")?.click());
  expect(onBesideChange).toHaveBeenLastCalledWith(false);
  await act(async () => root.unmount());
  root = createRoot(container);
  await render("running", vi.fn(), { onBesideChange });
  expect(toggle("Fill the window")).toBeNull();
  await act(async () => toggle("Show beside the chat")?.click());
  expect(onBesideChange).toHaveBeenLastCalledWith(true);
});

it("gives its place to any panel asked for, also one of another chat", async () => {
  const setComputerOpen = vi.fn();
  const setPanel = vi.fn();
  const openPanelInChat = vi.fn();
  let panel!: RightPanel;
  function Probe({ computerBeside }: { computerBeside: boolean }) {
    const computer = { computerBeside, setComputerOpen } as unknown as ComputerState;
    [panel] = usePanelInPlaceOfComputer(computer, {
      setPanel,
      openPanelInChat,
    } as unknown as RightPanel);
    return null;
  }
  await act(async () => root.render(<Probe computerBeside />));
  panel.setPanel(null);
  expect(setComputerOpen).not.toHaveBeenCalled();
  panel.setPanel("side-chat");
  panel.openPanelInChat("key", "settings", vi.fn());
  expect(setComputerOpen.mock.calls).toEqual([[false], [false]]);
  expect(setPanel).toHaveBeenLastCalledWith("side-chat");
  expect(openPanelInChat).toHaveBeenCalledOnce();
  await act(async () => root.render(<Probe computerBeside={false} />));
  panel.setPanel("settings");
  expect(setComputerOpen).toHaveBeenCalledTimes(2);
});
