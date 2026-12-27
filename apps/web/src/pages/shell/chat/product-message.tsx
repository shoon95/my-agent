import { useLingui } from "@lingui/react/macro";
import type { ProductItem } from "@rakazo/contracts";
import { composerDraftKey } from "@rakazo/core";
import { fetchFresh } from "@rakazo/core/query";
import { priceAlertText, productBuyText } from "@rakazo/i18n/product-buy";
import { restockNotifyText } from "@rakazo/i18n/restock-notify";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { offerComposerText } from "../../../lib/composer/composer-draft";
import type { ArtifactTarget } from "../../../lib/pages/artifact-open";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { useChatCart } from "./chat-cart";
import { ProductsBlockView } from "./products-block";

export function ProductMessage({
  messageId,
  items,
  offset,
  target,
}: {
  messageId: string;
  items: readonly ProductItem[];
  offset: number;
  target: ArtifactTarget;
}) {
  const cart = useChatCart();
  function offer(text: string | undefined) {
    if (text) offerComposerText(composerDraftKey(target), text);
  }
  const priceAlert = usePriceAlert((item) => offer(priceAlertText(item)));
  return (
    <ProductsBlockView
      items={items}
      target={target}
      onBuy={(item) => offer(productBuyText(item))}
      onNotifyRestock={(item) => offer(restockNotifyText(item))}
      onPriceAlert={priceAlert}
      onBuyFromCart={
        cart?.checkout
          ? (index) => {
              const entry = cart.entry(messageId, offset + index);
              if (entry) cart.checkout?.([entry]);
            }
          : undefined
      }
      inCart={cart ? (index) => Boolean(cart.entry(messageId, offset + index)) : undefined}
      onCart={
        cart?.setItem
          ? (index, inCart) => cart.setItem?.({ messageId, index: offset + index, inCart })
          : undefined
      }
    />
  );
}

/** Asks for a price alert; absent unless the server's last answer said it can watch a price. */
function usePriceAlert(offer: (item: ProductItem) => void) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const read = useSpaceQueries().me.queryOptions();
  // The shell reads this for every chat, so a card only looks at the answer.
  const me = useQuery({ ...read, enabled: false }).data;
  const ask = useSave({
    failed: t`Try again.`,
    save: async (_: ProductItem) => {
      // The server can have been put back to an older one since the chat opened.
      const { priceWatchEnabled } = await fetchFresh(queryClient, read, { reuse: true });
      if (!priceWatchEnabled) throw new Error(t`This server can't watch prices yet.`);
    },
    onSaved: (_, item) => offer(item),
  });
  return me?.priceWatchEnabled ? ask.run : undefined;
}
