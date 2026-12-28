import { useEffect } from "react";

/** 다시 켜면 사라지는 것이 화면에 있는 동안에는 새 버전으로 바꾸지 않는다. */
const holds = new Set<symbol>();

export function holdReload(): () => void {
  const hold = Symbol("reload");
  holds.add(hold);
  return () => {
    holds.delete(hold);
  };
}

export function reloadHeld(): boolean {
  return holds.size > 0;
}

/** 화면에 저장하지 않은 것이 있는 동안 미룬다. */
export function useHoldReload(unsaved: boolean): void {
  useEffect(() => (unsaved ? holdReload() : undefined), [unsaved]);
}
