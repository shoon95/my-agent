import { displayKoreanNumber, koreanNumber } from "./korean-number.js";

/** Calling codes of the countries bots can call. The US and Canada share one numbering plan. */
const CALLING_CODES = { US: "1", CA: "1", KR: "82" } as const;

export type CallingCode = (typeof CALLING_CODES)[keyof typeof CALLING_CODES];

const DEFAULT_CALLING_CODES: readonly CallingCode[] = ["1"];

/** The calling codes of TELEPHONY_COUNTRIES, such as "US,CA,KR". Empty means the US and Canada. */
export function callingCodesFor(countries = ""): readonly CallingCode[] {
  const wanted = countries
    .split(",")
    .map((country) => country.trim().toUpperCase())
    .filter(Boolean);
  if (!wanted.length) return DEFAULT_CALLING_CODES;
  const known = (country: string): country is keyof typeof CALLING_CODES =>
    Object.hasOwn(CALLING_CODES, country);
  const unknown = wanted.filter((country) => !known(country));
  if (unknown.length) {
    throw new Error(`TELEPHONY_COUNTRIES: unknown ${unknown.join(", ")}. Use US, CA and KR.`);
  }
  if (wanted.includes("US") !== wanted.includes("CA")) {
    throw new Error("TELEPHONY_COUNTRIES: list US and CA together. They share one numbering plan.");
  }
  return [...new Set(wanted.filter(known).map((country) => CALLING_CODES[country]))];
}

/** Whose numbers can be called, for sentences such as "Only US and Canadian numbers". */
export function callableNumbersLabel(codes: readonly CallingCode[]): string {
  if (!codes.includes("82")) return "US and Canadian";
  return codes.includes("1") ? "US, Canadian and South Korean" : "South Korean";
}

/**
 * Area codes in the numbering plan that are outside the US and Canada (the Caribbean and
 * Bermuda, where one-ring and premium scams cluster), or are not places: personal, carrier,
 * government and premium-rate codes.
 */
const REFUSED_AREA_CODES = new Set([
  "242",
  "246",
  "264",
  "268",
  "284",
  "345",
  "441",
  "473",
  "649",
  "658",
  "664",
  "721",
  "758",
  "767",
  "784",
  "809",
  "829",
  "849",
  "868",
  "869",
  "876",
  "456",
  "500",
  "521",
  "522",
  "523",
  "524",
  "525",
  "526",
  "527",
  "528",
  "529",
  "533",
  "544",
  "566",
  "577",
  "588",
  "600",
  "622",
  "700",
  "710",
  "900",
]);

/**
 * The number a bot may call, as E.164, or why not. Calls stay within the numbering plans the
 * deployment allows, and never reach emergency, short service or premium-rate numbers. The
 * telephony account's own geographic permissions are the operator's backstop.
 */
export function callableNumber(
  input: string,
  codes: readonly CallingCode[] = DEFAULT_CALLING_CODES,
): { number: string } | { error: string } {
  const trimmed = input.trim();
  if (/[^\d\s()+.-]/.test(trimmed)) return { error: "Give the phone number as digits only." };
  if (!codes.includes("82")) return northAmericanNumber(trimmed);
  const international = /^\(?\+/.test(trimmed);
  const groups = trimmed.match(/\d+/g) ?? [];
  const digits = groups.join("");
  const korean = koreanNumber(`${international ? "+" : ""}${groups.join("-")}`);
  if (korean) return { number: korean };
  const northAmerica = codes.includes("1");
  if (international && northAmerica && digits.startsWith("1")) {
    return northAmericanNumber(`+${digits}`);
  }
  if (international && !digits.startsWith("82")) {
    return { error: `Only ${callableNumbersLabel(codes)} numbers can be called.` };
  }
  // Without +1 this may be a Korean number that lost its 0 or its +: 32-2000-0000, 82-2-200-0000.
  if (!international && northAmerica && /^[1-9]\d{9}/.test(digits)) {
    return {
      error:
        "Which country is this number in? Give it with its country code: +1 for the US and Canada, +82 for South Korea. Ask the user if you are not sure.",
    };
  }
  return {
    error:
      "That is not a South Korean number that can be called. Give the full number as it is dialed in South Korea, with its area code (02-...), or with +82. Area code, 010 and 070 numbers and nationwide numbers such as 1588-... can be called. Emergency and other short numbers, and numbers that start with 00, 030, 050, 060 or 080, cannot: look for the business's ordinary number.",
  };
}

/** The US and Canada, without emergency, N11 service and premium-rate numbers. */
function northAmericanNumber(trimmed: string): { number: string } | { error: string } {
  let digits = trimmed.replace(/\D/g, "");
  if (trimmed.startsWith("+") && !digits.startsWith("1")) {
    return { error: "Only US and Canadian numbers can be called." };
  }
  if (digits.length === 10) digits = `1${digits}`;
  if (digits.length !== 11 || !digits.startsWith("1")) {
    return { error: "That is not a full US or Canadian phone number with its area code." };
  }
  const area = digits.slice(1, 4);
  const exchange = digits.slice(4, 7);
  if (!/^[2-9]/.test(area) || !/^[2-9]/.test(exchange)) {
    return { error: "That is not a valid US or Canadian phone number." };
  }
  if (/^[2-9]11$/.test(area) || /^[2-9]11$/.test(exchange)) {
    return { error: "Emergency and N11 service numbers cannot be called." };
  }
  if (REFUSED_AREA_CODES.has(area) || exchange === "976") {
    return { error: "Only ordinary US and Canadian numbers can be called." };
  }
  return { number: `+${digits}` };
}

/** "+18005551234" as "(800) 555-1234" and "+82220000000" as "02-2000-0000", for cards. */
export function displayPhoneNumber(e164: string): string {
  const match = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164);
  if (match) return `(${match[1]}) ${match[2]}-${match[3]}`;
  return displayKoreanNumber(e164) ?? e164;
}
