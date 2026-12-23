/** Addresses, credits and the hosted service still name the product itself. */
const PRODUCT_NAME = /\bRakazo\b(?![.]com|\s+(?:credits?|크레딧|Cloud))/g;

/** The name people see in a personal build (`EXPO_PUBLIC_MOA=1`), in place of the product's. */
export function withPersonalName(text: string): string {
  return text.replace(PRODUCT_NAME, "모아");
}

/** Renames a catalog's wording only: some keys hold the product's name too, and are looked up as is. */
export function withPersonalNames<T extends object>(messages: T): T {
  return JSON.parse(JSON.stringify(messages), (_key, value) =>
    typeof value === "string" ? withPersonalName(value) : value,
  );
}
