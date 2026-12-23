import type { SensitiveKind } from "@rakazo/contracts";
import { expectLinearTime } from "@rakazo/contracts/test-timing";
import { describe, expect, it } from "vitest";
import { findSensitiveArgs, findSensitiveText, hideInText } from "./sensitive-text.js";

// Every number here is made up: serials are zeros or runs, and cards are the networks' test numbers.
const TOKEN = `Aa1${"b2C3".repeat(8)}`;
const DOTS = "••••••••";

/** Built from parts, so nothing here reads as a real key. */
const pem = (edge: string) => `-----${edge} RSA PRIVATE ${"KEY"}-----`;
const LOCKED_KEY = `${pem("BEGIN")}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,00AA\n\nAAAA\n${pem("END")}`;

/** What to find, how the card shows it, and texts that each hold exactly that one. */
const FOUND: Array<[SensitiveKind, value: string, masked: string, texts: string[]]> = [
  [
    "resident_number",
    "0001013000008",
    "000101-•••••••",
    [
      "주민번호 000101-3000008",
      "0001013000008입니다",
      "０００１０１－３００００08",
      // A word for some other number says nothing once another word follows it.
      "예약자 홍길동 000101-3000008",
      "관리자 홍길동 000101-3000008",
      "주문자 홍길동 / 000101-3000008",
      "상품 신청자 000101-3000008",
      "승인 부탁드려요. 000101-3000008",
      "000101 - 3000008",
      "주민번호 000101 3000008",
      "주민번호\t000101\t3000008",
      "000101\n3000008",
      "000101.3000008",
      "000101/3000008",
      "000101~3000008",
      "000101ㅡ3000008",
      "https://example.com/b?rrn=000101-3000008",
    ],
  ],
  ["resident_number", "0001017000001", "000101-•••••••", ["000101-7000001"]],
  ["resident_number", "0001013000001", "000101-•••••••", ["주민등록번호: 000101-3000001"]],
  // Births since October 2020 have no check digit, so only a label tells.
  [
    "resident_number",
    "2101013000002",
    "210101-•••••••",
    [
      "주민등록번호: 210101-3000002",
      "주민등록번호\n210101 3000002",
      "**주민번호:** 2101013000002",
      "<td>주민번호</td><td>210101-3000002</td>",
    ],
  ],
  ["resident_number", "8801121000137", "880112-•••••••", ["주민번호 8801121000137"]],
  [
    "card_number",
    "4242424242424242",
    "•••• 4242",
    ["4242 4242 4242 4242 12/30", "예약 결제는 4242424242424242로 해 주세요"],
  ],
  ["card_number", "5555555555554444", "•••• 4444", ["카드번호는 5555555555554444"]],
  ["card_number", "378282246310005", "•••• 0005", ["3782-822463-10005"]],
  [
    "passport_number",
    "M12345678",
    "M••••••78",
    [
      "여권번호는 M12345678",
      "**여권번호:** M12345678",
      "- **여권번호**: M12345678",
      "<td>여권번호</td><td>M12345678</td>",
      "여권번호\nM12345678",
    ],
  ],
  ["passport_number", "M000A0001", "M••••••01", ["M000A0001"]],
  ["passport_number", "ab0000001", "a••••••01", ["Passport No: ab0000001"]],
  ["driver_license", "110000000100", "11••••••••00", ["11-00-000001-00", "면허번호 110000000100"]],
  ["password", "letmein", DOTS, ["비밀번호: letmein"]],
  ["password", "1234", DOTS, ["와이파이 비번은 1234예요"]],
  ["password", "1234*", DOTS, ["공동현관 비밀번호 1234*"]],
  ["password", "ab**12", DOTS, ["비밀번호: ab**12"]],
  [
    "password",
    "hunter2x",
    DOTS,
    [
      'Password: "hunter2x".',
      "- **아이디:** hong\n- **비밀번호:** hunter2x",
      "비밀번호: <b>hunter2x</b>",
      "*비밀번호:* hunter2x",
      "- **Password:** hunter2x",
      "- **비밀번호**: `hunter2x`",
      "| 비밀번호 | hunter2x |",
      '<td>비밀번호</td>\n<td style="padding: 8px">hunter2x</td>',
      "비밀번호는 hunter2x입니다",
      "비밀번호는 hunter2x이고 층은 3층",
      "비밀번호는 hunter2x로 해 주세요",
      // Only the passcode right after a meeting's ID or link is the meeting's.
      "회의 ID: 845 1234 5678\n와이파이 비밀번호: hunter2x",
      "https://us02web.zoom.us/j/84512345678 회의 뒤에 바꿀 관리자 비밀번호: hunter2x",
      "https://zoom.us/signin\n비밀번호: hunter2x",
    ],
  ],
  ["password", "482913", DOTS, ["Passcode: 482913", "회의실 비밀번호: 482913"]],
  ["password", "hunter2x-2026", DOTS, ["회의 ID: 845 1234 5678\n비밀번호: hunter2x-2026"]],
  ["password", "hunter2!", DOTS, ["아이디/비밀번호: hong / hunter2!", "ID/PW: hong12/hunter2!"]],
  ["api_key", `sk-${TOKEN}`, `sk${DOTS}`, [`sk-${TOKEN}`, `Authorization: Bearer sk-${TOKEN}`]],
  ["api_key", TOKEN, DOTS, [`API 키는 ${TOKEN}`]],
  ["api_key", `sk-or-v1-${TOKEN.toLowerCase()}`, `sk${DOTS}`, [`sk-or-v1-${TOKEN.toLowerCase()}`]],
  ["api_key", `${pem("BEGIN")}\nAAAA`, DOTS, [`${pem("BEGIN")}\nAAAA`]],
  // An older key with a passphrase has dashes in its header lines.
  ["api_key", LOCKED_KEY, DOTS, [`${LOCKED_KEY}\n감사합니다`]],
];

const LEFT_ALONE = [
  "010-1234-5678로 연락 주세요, +82 10-1234-5678, 02-123-4567, 1588-1234",
  "사업자등록번호 123-45-67890, 국민 123456-01-123456, 신한 110-123-456789",
  "법인등록번호 000101-3000008",
  "주문번호: 000101-3000008",
  "예약 번호 000101-3000008",
  "거래번호 000101-3000008, 문서번호: 000101-3000008, 티켓번호 000101-3000008",
  "Invoice no. 000101-3000008, Confirmation no. 000101-3000008",
  "**주문번호:** 4242424242424242, order #4242424242424242",
  "주문번호\n000101-3000008",
  "결제번호 251215-3456789 환불 부탁드립니다.",
  "주문번호\n251215-3456789",
  "900101-1234567, 210101-3000002",
  // A date and an amount side by side, as in rows pasted from a sheet.
  "날짜\t금액\t내용\n000101\t3000008\t식대",
  "000101 3000008 식대",
  "바코드 8801234567893, 8801234567893",
  "8801121000137, 8801062000012, 8801045000015",
  "1766361600000 2026-12-22T09:30:00.000Z 20261222093000",
  "https://example.com/feed?_=1811078712115",
  "2612220930000005",
  "4242 4242 4242 4241, 1234 5678 1234 5670, 0.4242424242424242",
  "chat_id: -1000101300000, id 0001013000008",
  "00010130-0000-4242-8242-424242424242 4242424242424242abcdef",
  "운송장 1234-5678-9012, 123456789012",
  "모델명 M000A0001",
  "비밀번호는 8자 이상이에요. Password is 8-16 characters",
  "password: required, 비밀번호 찾기: https://example.com/reset1",
  "비밀번호는 2026년에 바꿨어요. 비밀번호는 2026-12-22에 바꿨어요.",
  "비밀번호 12/22까지 변경 부탁드립니다. 비밀번호 12.22 변경 완료",
  "비밀번호 12/22(화)까지 변경, 비밀번호는 2026.12.22(화)에 바꿨어요.",
  "| 비밀번호 | 12/22 변경 |",
  "비번은 14:00부터 이틀, 비번은 9:30~18:00",
  "회의 ID: 845 1234 5678\n암호: 482913",
  "**Meeting ID:** 845 1234 5678\n**Passcode:** 482913",
  "https://us02web.zoom.us/j/84512345678?pwd=QmFzZTY0U3RyaW5n.1\n회의 비밀번호: 482913",
  "https://teams.microsoft.com/l/meetup-join/19%3ameeting_a1/0 (Passcode: aB3dE5)",
  "비밀번호는 1Password에 저장해 뒀어요. 비밀번호: Slack에 보냈어요.",
  "https://meet.example.com/j/84512345678?pwd=aB3dE5fG7h",
  "password: z.string().min(8), password: process.env.DB_PASSWORD!",
  "비밀번호: ****, 비밀번호: ____, password: {{password1}}, pw=$PW_1",
  "sk-learn-tutorial-2026-part-1, risk-management-2026-plan",
  "API key: see the settings page",
];

describe("findSensitiveText", () => {
  it.each(
    FOUND.flatMap(([kind, value, masked, texts]) =>
      texts.map((text) => [text, kind, value, masked] as const),
    ),
  )("finds one in %j", (text, kind, value, masked) => {
    expect(findSensitiveText(text)).toMatchObject([{ kind, value, masked }]);
  });

  it.each(LEFT_ALONE)("leaves %j alone", (text) => {
    expect(findSensitiveText(text)).toEqual([]);
  });

  it("reads a long text in linear time", () => {
    for (const piece of [
      ...["여권 ", "비밀번호 ", " ", "0", "4242 ", "-----BEGIN ", "면허", "a-"],
      ...[pem("BEGIN"), `${pem("BEGIN")} - `],
    ])
      expectLinearTime(() => findSensitiveText(piece.repeat(200_000 / piece.length)));
  });
});

describe("findSensitiveArgs", () => {
  it.each<[string, unknown, string[]]>([
    [
      "an argument's name as what its value is",
      {
        to: ["office@example.com"],
        profile: { userPassword: "letmein", passport_number: "M00000001" },
        cardNumber: 4242424242424242,
        message_id: "4242424242424242",
      },
      ["password letmein", "passport_number M00000001", "card_number 4242424242424242"],
    ],
    [
      "a number typed over several fields",
      { actions: [{ text: "000101" }, { text: "3000008" }] },
      ["resident_number 0001013000008"],
    ],
    [
      "one set over several fields",
      { actions: [{ value: "000101" }, { value: "3000008" }] },
      ["resident_number 0001013000008"],
    ],
    ["no number in unrelated fields", { actions: [{ text: "홍길동" }, { text: "3000008" }] }, []],
    [
      "arguments written as JSON",
      { arguments: JSON.stringify({ body: "비밀번호: hunter2x\n감사합니다" }) },
      ["password hunter2x"],
    ],
  ])("reads %s", (_, args, found) => {
    expect(findSensitiveArgs(args).map(({ kind, value }) => `${kind} ${value}`)).toEqual(found);
  });
});

describe("hideInText", () => {
  it.each([
    ["a secret within a password", "Password: demo9876!123456", "123456", "Password: [redacted]"],
    ["a secret within a number", "Kim 000101-3000008", "3000008", "Kim [redacted]"],
    [
      "a number within a secret",
      "Kim tok-000101-3000008-x",
      "tok-000101-3000008-x",
      "Kim [redacted]",
    ],
    ["a secret across the end of one", "000101-3000008 mo", "0008 m", "[redacted]o"],
    ["the two apart", "000101-3000008, k3y", "k3y", "000101-•••••••, [redacted]"],
    ["neither", "Order [9007199254740993]", "k3y", "Order [9007199254740993]"],
  ])("leaves no rest of %s", (_, text, secret, shown) => {
    expect(hideInText(text, findSensitiveText(text), [secret])).toBe(shown);
  });

  it.each([
    ["written plainly", '["000101-3000008"]', '["000101-•••••••"]'],
    ["with an escape", '["000101-300000\\u0038", "\\u0061"]', '["••••••••", "\\u0061"]'],
    ["as a power", "[4.242424242424242e15]", '["••••••••"]'],
    ["beside an escape", '["\\"000101-3000008\\""]', '["\\"000101-•••••••\\""]'],
    ["before a backslash", '{"password": "hunter2x\\\\"}', '{"password": "••••••••"}'],
    ["with an escaped quote", '{"password": "hunt\\"er2x"}', '{"password": "••••••••"}'],
    ["in JSON within it", String.raw`["{\"a\":\"000101-300000\\u0038\"}"]`, '["••••••••"]'],
    ["beside a secret", '["000101-300000\\u0038", "k3y"]', '["••••••••", "[redacted]"]'],
    [
      "over a shorter value",
      '{"pwd": "000101", "note": "000101\\n3000008"}',
      '{"pwd": "••••••••", "note": "••••••••"}',
    ],
    ["on two lines", '{"note": "000101\\n3000008"}', '{"note": "••••••••"}'],
  ])("hides what a JSON text holds %s, and keeps the rest as it was written", (_, held, shown) => {
    const [text, expected] = [held, shown].map((part) => `[9007199254740993,  ${part}]`);
    expect(hideInText(text!, findSensitiveArgs({ text }), ["k3y"])).toBe(expected);
  });

  it("uses the marker it is given in a JSON text too", () => {
    const text = '["000101-3000008", "000101-300000\\u0038"]';
    expect(hideInText(text, findSensitiveArgs({ text }), [], "[x]")).toBe('["[x]", "[x]"]');
  });

  it("hides a secret that is itself JSON", () => {
    const secret = '{"id": 7, "key": "000101-300000\\u0038"}';
    expect(hideInText(secret, findSensitiveArgs({ secret }), [secret])).toBe("[redacted]");
  });
});
