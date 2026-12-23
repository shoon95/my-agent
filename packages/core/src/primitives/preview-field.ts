/** A field cannot introduce a new approval row. Keep joiners for emoji and script shaping. */
export function previewField(value = "") {
  return value.replace(/\r\n|[\\↵\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (char) => {
    if (char === "\u200c" || char === "\u200d") return char;
    if (/[\r\n\p{Zl}\p{Zp}]/u.test(char)) return " ↵ ";
    return `\\u{${char.codePointAt(0)!.toString(16)}}`;
  });
}

/** `previewField` with backslashes as they are, so a Windows path reads as one. */
export const previewLine = (text: string) => text.replace(/[^\\]+/g, (part) => previewField(part));
