import { protectedValues, redactSecrets } from "@rakazo/core";
import { normalizedHttpUrl } from "@rakazo/core/egress";

/** The whole host of an address on a card, since a part of it can pass for another site. */
export function urlHost(address: unknown, secrets: string[]): string | undefined {
  const url = typeof address === "string" ? normalizedHttpUrl(address) : undefined;
  if (!url) return undefined;
  // A host is in small letters, where a search for a secret as written would miss it.
  const small = protectedValues(secrets).map((secret) => secret.toLowerCase());
  return redactSecrets(new URL(url).hostname, small);
}
