import { useEffect, useMemo, useState } from "react";
import type { ComposerDraftScope } from "../../composer/composer-draft";
import {
  readComposerDraft,
  saveUnsavedDraft,
  writeComposerDraft,
} from "../../composer/composer-draft";
import { subscribeAppState } from "../../platform/app-foreground";

/**
 * Text shared into a chat from another app and not sent yet, kept apart from what the person
 * types. It is saved as the typed draft is, in a folder of its own under the same chat key.
 */
export function useSharedDraft(chat: ComposerDraftScope | undefined) {
  const scope = useMemo(
    () => chat && { ...chat, userId: `${chat.userId}:shared` },
    [chat?.apiBase, chat?.userId, chat?.threadKey],
  );
  const [draft, setDraft] = useState(() => ({ scope, text: readComposerDraft(scope).text }));
  // A warm link to another chat reuses the screen.
  if (draft.scope !== scope) setDraft({ scope, text: readComposerDraft(scope).text });

  function setSharedText(text: string) {
    const saved = scope !== undefined && writeComposerDraft(scope, text, []);
    setDraft({ scope, text });
    return saved;
  }
  // What could not be saved is tried again when the app or this chat is left.
  useEffect(() => {
    if (!scope) return;
    const retry = () => saveUnsavedDraft(scope);
    const unsubscribe = subscribeAppState((state) => {
      if (state !== "active") retry();
    });
    return () => {
      unsubscribe();
      retry();
    };
  }, [scope]);
  return {
    sharedText: draft.text,
    setSharedText,
    /**
     * Reads what is saved, so a second share that lands before a render keeps the first. False when
     * it could not be saved.
     */
    addSharedText: (text: string) =>
      setSharedText([readComposerDraft(scope).text, text].filter(Boolean).join("\n\n")),
  };
}
