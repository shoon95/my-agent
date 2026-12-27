// @vitest-environment jsdom
import type { ComponentProps } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SidebarRoster } from "./sidebar-roster";
import { sidebarGroupsForSpaces } from "./space-sidebar";

const noop = () => {};
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    ...{ matches: false, addEventListener: noop, removeEventListener: noop },
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = noop;
      unobserve = noop;
      disconnect = noop;
    },
  );
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

it("공간이 하나이고 첫 제목이 섹션이면 섹션 메뉴에서 공간 설정을 연다", async () => {
  const section = { id: "s1", name: "Work", position: 0 };
  const bot = {
    ...{ id: "bot-1", name: "Worker", spaceId: "space-1", sectionId: "s1", status: "idle" },
    ...{ color: "#111111", description: "", preview: "", updatedAt: new Date().toISOString() },
  };
  const space = { id: "space-1", name: "Home", bots: [bot], groups: [], botSections: [section] };
  const openSpaceSettings = vi.fn();
  const props = {
    inbox: { labels: new Map(), options: [] },
    sidebarGroups: sidebarGroupsForSpaces([space] as never, ""),
    collapsedSidebarSections: new Set(),
    dismissedRunErrorIds: new Set(),
    botsSidebarDensity: "comfortable",
    chatMenu: { menu: null, setMenu: noop, content: null, has: () => true },
    ...{ botSections: [section], spaces: [space], activeSnapshot: null },
    ...{ rosterDropAction: () => null, openSpaceSettings },
  } as unknown as ComponentProps<typeof SidebarRoster>;
  await act(async () => root.render(<SidebarRoster {...props} />));

  expect(document.querySelector('[aria-label="Settings for Home"]')).toBeNull();
  await act(async () =>
    document.querySelector<HTMLElement>('button[aria-label="Actions for Work"]')!.click(),
  );
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  expect(items.map((item) => item.textContent)).toEqual([
    "Rename section",
    "Settings for Home",
    "Delete section",
  ]);
  await act(async () => items[1]!.click());
  expect(openSpaceSettings).toHaveBeenCalledWith("space-1");
});
