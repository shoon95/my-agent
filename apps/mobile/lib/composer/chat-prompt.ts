import { composerDraftScope, readComposerDraft, writeComposerDraft } from "./composer-draft";
import { offerComposerText } from "./composer-offer";

/** 봇의 대화를 열기 전에 입력 칸에 글을 남긴다. 적던 글이 있으면 그 뒤에 붙는다. 보내는 것은 사용자가 한다. */
export function leaveChatPrompt(
  userId: string,
  bot: { id: string; threadId?: string },
  prompt: string,
): void {
  const scope = composerDraftScope(userId, bot.id, undefined, bot.threadId);
  if (scope) {
    const existing = readComposerDraft(scope);
    const nextText = existing?.text.trim() ? `${existing.text} ${prompt}` : prompt;
    writeComposerDraft(scope, nextText, existing?.bindings ?? []);
  }
  offerComposerText(bot.id, prompt);
}
