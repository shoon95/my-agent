import { useEffect, useRef, useState } from "react";

/** Whether an input method is composing a syllable in the field, and a wait for it to finish. */
export function useImeComposing() {
  const [composing, setComposing] = useState(false);
  const waiting = useRef<(() => void)[] | null>(null);
  function start() {
    waiting.current ??= [];
    setComposing(true);
  }
  function end() {
    for (const resume of waiting.current ?? []) resume();
    waiting.current = null;
    setComposing(false);
  }
  // Leaving the chat ends it without an event.
  useEffect(() => end, []);
  return {
    composing,
    fieldEvents: { onCompositionStart: start, onCompositionEnd: end, onBlur: end },
    /** Null when nothing is being composed. Rewriting the field sooner breaks the syllable. */
    composed: () => waiting.current && new Promise<void>((done) => waiting.current?.push(done)),
  };
}
