import { createKeyedListeners } from "@rakazo/core";

type Offer = {
  text: string;
  /** The text ends where the person still has to type, so the composer opens there. */
  unfinished?: boolean;
};
const offers = createKeyedListeners<Offer>();

/** Text a card in a chat hands to that chat's composer; the person still sends it. */
export const offerComposerText = (key: string, text: string, options?: Omit<Offer, "text">) =>
  offers.emit(key, { text, ...options });
export const subscribeComposerOffer = offers.subscribe;
