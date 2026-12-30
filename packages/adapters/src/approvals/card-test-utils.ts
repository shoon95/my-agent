import type { MessageBlock } from "@rakazo/contracts";
import { EXPLAINS_MARK } from "@rakazo/core";

type Ask = Extract<MessageBlock, { kind: "ask" }>;

export function askCard(block: MessageBlock): Ask {
  if (block.kind !== "ask") throw new Error("expected an ask");
  return block;
}

/** What a card shows before its details are opened. */
export function inSightOf(block: MessageBlock): string[] {
  const { detail = "", words, detailFolded } = askCard(block);
  if (!detailFolded) return detail ? detail.split("\n") : [];
  const shown = (words?.detail ?? []).filter(({ say }) => say === EXPLAINS_MARK);
  return shown.map(({ at }) => detail.slice(...at));
}

/** The card without the shortened starts and the sites of addresses that show before its details. */
export function withoutStarts(block: MessageBlock): Ask {
  const card = askCard(block);
  let detail = card.detail ?? "";
  for (const { at, say } of [...(card.words?.detail ?? [])].reverse()) {
    if (say !== EXPLAINS_MARK || at[1] !== detail.length) continue;
    const site = `//${detail
      .slice(...at)
      .split(": ")
      .at(-1)}`;
    if (!detail.endsWith("…") && !detail.slice(0, at[0]).includes(site)) continue;
    detail = detail.slice(0, Math.max(0, at[0] - 1));
  }
  const marks = card.words?.detail?.filter(({ at }) => at[1] <= detail.length);
  return { ...card, detail: detail || undefined, words: { ...card.words, detail: marks } };
}
