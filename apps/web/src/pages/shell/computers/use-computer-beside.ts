import { useCallback, useLayoutEffect, useState } from "react";
import { useEventListener } from "../../../lib/use-event-listener";
import { useBotsSidebarWidth } from "../sidebar/sidebar-layout";
import type { RightPanel } from "../use-right-panel";
import type { ComputerState } from "./use-computer";

const FULL_WINDOW_KEY = "rakazo:computer-full-window";
/** 대화를 읽고 쓰기에 편한 너비. 남은 자리는 대화와 봇 화면이 1대 2로 나누므로 화면은 720px 이상이다. */
const MIN_CHAT_WIDTH = 360;

export function computerFitsBeside(viewportWidth: number, sidebarWidth: number): boolean {
  return viewportWidth - sidebarWidth >= MIN_CHAT_WIDTH * 3;
}

function readFullWindow(): boolean {
  try {
    return localStorage.getItem(FULL_WINDOW_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * 창이 넓으면 봇 화면을 대화 옆에 두고, 좁거나 사용자가 크게 보기를 골랐으면 창을 가득 채운다.
 * 고른 크기는 이 브라우저가 기억한다.
 */
export function useComputerBeside(onBesideChange?: (beside: boolean) => void) {
  const sidebarWidth = useBotsSidebarWidth();
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const [fullWindow, setFullWindow] = useState(readFullWindow);
  useEventListener(window, "resize", () => setViewportWidth(window.innerWidth));
  const fits = computerFitsBeside(viewportWidth, sidebarWidth);
  const beside = fits && !fullWindow;
  useLayoutEffect(() => {
    onBesideChange?.(beside);
    return () => onBesideChange?.(false);
  }, [beside, onBesideChange]);
  function toggleFullWindow() {
    const next = !fullWindow;
    setFullWindow(next);
    try {
      localStorage.setItem(FULL_WINDOW_KEY, next ? "1" : "0");
    } catch {
      // 저장소를 못 써도 지금 화면의 크기는 바뀐다.
    }
  }
  return { fits, beside, toggleFullWindow };
}

/** 대화 옆의 봇 화면은 패널 자리에 있으므로, 어디서든 패널을 부르면 화면을 닫는다. */
export function usePanelInPlaceOfComputer(
  { computerBeside, setComputerOpen }: ComputerState,
  rightPanel: RightPanel,
): [RightPanel, RightPanel["setPanel"]] {
  const { setPanel: showPanel, openPanelInChat } = rightPanel;
  const setPanel = useCallback<RightPanel["setPanel"]>(
    (panel) => {
      if (computerBeside && panel !== null) setComputerOpen(false);
      showPanel(panel);
    },
    [computerBeside, setComputerOpen, showPanel],
  );
  return [
    {
      ...rightPanel,
      setPanel,
      openPanelInChat: (destKey, panel, navigateToChat) => {
        if (computerBeside && panel !== null) setComputerOpen(false);
        openPanelInChat(destKey, panel, navigateToChat);
      },
    },
    setPanel,
  ];
}
