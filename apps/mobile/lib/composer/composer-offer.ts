import { createKeyedListeners } from "@rakazo/core";
import { createContext } from "react";

type Offer = {
  text: string;
  /** The text ends where the person still has to type, so the composer opens there. */
  unfinished?: boolean;
};
const offers = createKeyedListeners<Offer>();

/**
 * The key of the composer in the chat a card is shown in, which for a side chat is its own rather
 * than its bot's; empty where there is none.
 */
export const ComposerKeyContext = createContext("");

/** Text a card in a chat hands to that chat's composer; the person still sends it. */
export const offerComposerText = (key: string, text: string, options?: Omit<Offer, "text">) =>
  offers.emit(key, { text, ...options });
export const subscribeComposerOffer = offers.subscribe;
