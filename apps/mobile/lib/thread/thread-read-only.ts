import { createContext, useContext } from "react";

export const ThreadReadOnlyContext = createContext(false);
export function useThreadReadOnly() {
  return useContext(ThreadReadOnlyContext);
}

/** True around cards being picked to answer together, which then draw no buttons of their own. */
export const AnswersHiddenContext = createContext(false);
