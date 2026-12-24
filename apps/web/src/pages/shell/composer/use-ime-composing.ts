import { useEffect, useState } from "react";

/** What waits for the syllable being composed in a chat's field, by draft key. */
const waiting = new Map<string, (() => void)[]>();

function finish(draftKey: string) {
  const resumes = waiting.get(draftKey);
  waiting.delete(draftKey);
  for (const resume of resumes ?? []) resume();
}

/**
 * A wait for that syllable, in whichever composer shows the chat now. Undefined when nothing is
 * being composed. Rewriting the field sooner breaks the syllable.
 */
export function composed(draftKey: string): Promise<void> | undefined {
  const resumes = waiting.get(draftKey);
  return resumes && new Promise<void>((done) => resumes.push(done));
}

/** Whether an input method is composing a syllable in the field. */
export function useImeComposing(draftKey: string) {
  const [composing, setComposing] = useState(false);
  function start() {
    if (!waiting.has(draftKey)) waiting.set(draftKey, []);
    setComposing(true);
  }
  function end() {
    finish(draftKey);
    setComposing(false);
  }
  // Leaving the chat ends it without an event.
  useEffect(() => () => finish(draftKey), [draftKey]);
  return {
    composing,
    fieldEvents: { onCompositionStart: start, onCompositionEnd: end, onBlur: end },
  };
}
