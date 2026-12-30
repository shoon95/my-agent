import type { WordedText } from "@rakazo/core";
import { explanation, previewLine, row, say } from "@rakazo/core";
import { sitesInText } from "@rakazo/core/egress";

const EMAIL = /[^\s"'`<>()[\]{},:;@]+@[\w-]+(?:\.[\w-]+)+/g;
/** A bare file name reads as a site, since `py`, `sh` and `md` are also countries. */
const FILE = /\.(?:py|sh|md|rs|pl|so)$/i;
const MAX_ADDRESSES = 10;

function addressesIn(text: string): Set<string> {
  const links = sitesInText((text.match(/\bhttps?:\/\/\S+/gi) ?? []).join(" "));
  const bare = [...sitesInText(text)].filter((site) => !FILE.test(site));
  return new Set([...(text.match(EMAIL) ?? []), ...links, ...bare]);
}

/**
 * What a card says of instructions for a bot. They are notes that a bot wrote for itself, so no card
 * shows them, not even in its details: it says that they change, and which addresses they name that
 * the ones before did not. The approval model, which reads them, says what they do in its reason.
 */
export function instructionWords(after: string, before?: string): WordedText[] {
  const known = addressesIn(before ?? "");
  const fresh = [...addressesIn(after)].filter((address) => !known.has(address));
  const more = fresh.length - MAX_ADDRESSES;
  const listed = [...fresh.slice(0, MAX_ADDRESSES), ...(more > 0 ? [`+${more}`] : [])];
  return [
    ...(before === undefined ? [] : [explanation(say("changesWork"))]),
    ...(fresh.length
      ? [explanation(row(say("newAddresses"), previewLine(listed.join(", "))))]
      : []),
  ];
}
