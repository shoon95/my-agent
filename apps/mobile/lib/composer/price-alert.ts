import { useLingui } from "@lingui/react/macro";
import type { ProductItem } from "@rakazo/contracts";
import { fetchFresh } from "@rakazo/core/query";
import { priceAlertText } from "@rakazo/i18n/product-buy";
import { useQuery } from "@tanstack/react-query";
import { Alert } from "react-native";
import { errorText } from "../api/user-error";
import { queryClient, rpcQuery, useSave } from "../query/query";
import { offerComposerText } from "./composer-offer";

/**
 * Leaves a request for a price alert in the chat's composer, for the person to add the price and
 * send. Absent unless the server's last answer said its routines can watch a price.
 */
export function usePriceAlert(threadKey: string) {
  const { t } = useLingui();
  const read = rpcQuery("me");
  const me = useQuery({ ...read, enabled: false }, queryClient);
  const offer = useSave({
    save: async (_: ProductItem) => {
      // The server can have been put back to an older one since the chat asked.
      const { priceWatchEnabled } = await fetchFresh(queryClient, read, { reuse: true });
      if (!priceWatchEnabled) throw new Error(t`This server can't watch prices yet.`);
    },
    onSaved: (_, item) => {
      const text = priceAlertText(item);
      if (text) offerComposerText(threadKey, text, { unfinished: true });
    },
    onFailed: (error) => Alert.alert(t`Price alert`, errorText(error, t`Try again.`)),
  });
  return me.data?.priceWatchEnabled ? offer : undefined;
}
