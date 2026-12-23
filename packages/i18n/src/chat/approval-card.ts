import { t } from "@lingui/core/macro";
import type { MessageBlock } from "@rakazo/contracts";
import type { CardPhrase } from "@rakazo/core";
import { plainCardTitle, settledApprovalTitle, wordCard } from "@rakazo/core";

type Ask = Extract<MessageBlock, { kind: "ask" }>;

/** `CARD_PHRASES` to the letter, for the catalogs. */
const PHRASES: Record<CardPhrase, (v: [string]) => string> = {
  allow: (v) => t`Allow ${v[0]}?`,
  createSpace: (v) => t`Create space “${v[0]}”?`,
  spaceApart: () =>
    t`Bots, groups, chats, files, memory, and integrations in this space stay separate from other spaces.`,
  command: () => t`Command`,
  name: () => t`Name`,
};

/** The card holds the whole English sentence by now, so every value it takes is there. */
const word = (phrase: CardPhrase, values: string[]) => PHRASES[phrase](values as [string]);

/** The card with its known sentences in the app's language, and the rest as the server wrote it. */
export function wordAsk(ask: Ask): Ask {
  if (!ask.words) return ask;
  return {
    ...ask,
    text: wordCard(ask.text, ask.words.text, word),
    detail: ask.detail && wordCard(ask.detail, ask.words.detail, word),
  };
}

/** What an answered card says beside its answer: the action it named, or what it asked. */
export function settledAskTitle(ask: Ask): string {
  const asked = wordAsk(ask).text;
  if (asked === ask.text || ask.words?.text?.[0]?.say === "allow")
    return settledApprovalTitle(ask.text);
  return plainCardTitle(asked);
}
