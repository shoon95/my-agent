import { describe, expect, it } from "vitest";
import { keysOn, newKeyPage, newKeys } from "./new-key-page.js";

const url = "https://console.example.test/keys";
const key = `sk-live_${"a1B2".repeat(6)}`;
const button = { ref: "e9", role: "button", name: "Create" };

describe("화면에서 새 키 찾기", () => {
  it("본문이나 읽기 전용 칸에 새로 보인 값만 고른다", () => {
    const before = keysOn({ url, tree: "old-key-1234567890abcdef\n- button" });
    const tree = `Copy it now\n${key}\nold-key-1234567890abcdef\n- button "Create" [ref=e9]`;
    expect(newKeys(before, { url, tree })).toEqual([key]);
    const elements = [{ ref: "e2", role: "textbox", name: "Key", value: key }];
    expect(newKeys(before, { url, tree: "", elements })).toEqual([key]);
  });

  it.each([
    ["줄인 값", "sk-live_a1B2a1B2a1B2…"],
    ["점으로 줄인 값", "sk-live_a1B2a1B2...a1B2"],
    ["주소", "https://example.test/keys/a1B2a1B2a1B2"],
    ["경로", "/settings/keys/a1B2a1B2a1B2a1B2"],
    ["메일", "person1234567890@example.test"],
    ["날짜", "2026-12-27T10:00:00Z"],
    ["낱말", "internationalization-settings"],
  ])("%s은 키로 읽지 않는다", (_name, text) => {
    expect([...keysOn({ url, tree: `${text}\n- button` })]).toEqual([]);
  });

  it("본문이 잘린 자리의 키는 앞부분일 수 있어 버린다", () => {
    const text = `Your key ${key}`;
    const cut = text.length - 4;
    const tree = `[page text: showing first ${cut} of ${text.length} characters]\n${text.slice(0, cut)}\n- button`;
    expect([...keysOn({ url, tree })]).toEqual([]);
  });

  it("여럿이면 시작 글자로 좁힌다", () => {
    const tree = `AKIA1234567890ABCDEF\n${key}`;
    expect(newKeys(new Set(), { url, tree })).toHaveLength(2);
    expect(newKeys(new Set(), { url, tree }, "sk-")).toEqual([key]);
  });
});

it("승인 카드에 쓸 사이트와 켜진 권한을 읽는다", () => {
  const elements = [
    { ref: "e1", role: "checkbox", name: "Read", value: "checked" },
    { ref: "e2", role: "checkbox", name: "Delete", value: "unchecked" },
    {
      ref: "e3",
      role: "combobox",
      name: "Expires",
      options: [
        { label: "30 days", value: "30", selected: true },
        { label: "Never", value: "0" },
      ],
    },
    button,
  ];
  expect(newKeyPage({ url, tree: "", elements }, button)).toEqual({
    origin: "https://console.example.test",
    button: "Create",
    selected: ["Read", "Expires: 30 days"],
    partial: false,
  });
  expect(newKeyPage({ url: "http://console.example.test", elements }, button)).toBeUndefined();
});
