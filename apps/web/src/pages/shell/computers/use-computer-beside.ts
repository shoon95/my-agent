import { useCallback, useLayoutEffect, useState } from "react";
import { useEventListener } from "../../../lib/use-event-listener";
import type { Panel } from "../right-panel-state";
import { useBotsSidebarWidth } from "../sidebar/sidebar-layout";
import type { ComputerState } from "./use-computer";

const FULL_WINDOW_KEY = "rakazo:computer-full-window";
/** 대화를 읽고 쓰기에 편한 너비와, 봇 화면의 글자를 읽을 수 있는 너비. */
const MIN_CHAT_WIDTH = 360;
const MIN_SCREEN_WIDTH = 640;

export function computerFitsBeside(viewportWidth: number, sidebarWidth: number): boolean {
  return viewportWidth - sidebarWidth >= MIN_CHAT_WIDTH + MIN_SCREEN_WIDTH;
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

/** 대화 옆의 봇 화면은 패널 자리에 있으므로, 패널을 부르면 화면을 닫는다. */
export function usePanelInPlaceOfComputer(
  { computerBeside, setComputerOpen }: ComputerState,
  setPanel: (panel: Panel) => void,
) {
  return useCallback(
    (panel: Panel) => {
      if (computerBeside && panel !== null) setComputerOpen(false);
      setPanel(panel);
    },
    [computerBeside, setComputerOpen, setPanel],
  );
}
