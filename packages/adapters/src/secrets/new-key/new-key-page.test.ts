import { describe, expect, it } from "vitest";
import { keysOn, newKeyPage, newKeys, sameKeyPage } from "./new-key-page.js";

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

  it("100자가 넘는 칸의 키를 잘린 값과 따로 세지 않는다", () => {
    const long = `sk-live_${"a1B2".repeat(40)}`;
    const elements = [{ ref: "e2", role: "textbox", name: "Key", value: long }];
    const tree = `Copy it now\n  - textbox "Key" [ref=e2]: ${long.slice(0, 100)}`;
    expect(newKeys(new Set(), { url, tree, elements })).toEqual([long]);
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
    mark: expect.any(String),
    button: "Create",
    selected: ["Read", "Expires: 30 days"],
  });
  expect(newKeyPage({ url: "http://console.example.test", elements }, button)).toBeUndefined();
});

it("칸을 다 읽지 못했거나 카드에 못 담거나 키를 만드는 단추가 아니면 승인받지 않는다", () => {
  const elements = [button];
  const cut = "[controls: showing 200 of 340 controls]\n- button";
  expect(newKeyPage({ url, tree: cut, elements }, button)).toBeUndefined();
  const many = Array.from({ length: 200 }, (_, index) => ({
    ref: `c${index}`,
    role: "checkbox",
    name: `Permission number ${index}`,
    value: "checked",
  }));
  expect(newKeyPage({ url, elements: [...many, button] }, button)).toBeUndefined();
  const list = { ref: "e1", role: "combobox", name: "Scopes", options: [], optionsTotal: 101 };
  expect(newKeyPage({ url, elements: [list, button] }, button)).toBeUndefined();
});

it.each([
  ["Create", true],
  ["+ Create new secret key", true],
  ["Generate token", true],
  ["새 키 만들기", true],
  ["발급", true],
  ["Reveal", true],
  ["+ New API key", true],
  ["새 토큰", true],
  ["앱 비밀번호 만들기", true],
  ["토큰 새로고침", false],
  ["Refresh token", false],
  ["Register new security key", false],
  ["Save new password", false],
  ["New password", false],
  ["Generate new recovery key", false],
  ["복구 키 만들기", false],
  ["Show password", false],
  ["보안 키 만들기", false],
  ["New project", false],
  ["Add SSH key", false],
  ["New SSH key", false],
  ["Add key", false],
  ["Add member", false],
  ["Create project", false],
  ["프로젝트 만들기", false],
  ["Delete key", false],
  ["Rotate key", false],
  ["Eliminar clave", false],
  ["키 재생성", false],
  ["Create key and pay", false],
  ["Continue", false],
])("단추 %s: 누를 수 있는지 %s", (name, allowed) => {
  expect(Boolean(newKeyPage({ url, elements: [button] }, { ...button, name }))).toBe(allowed);
});

it("같은 사이트라도 다른 프로젝트나 바뀐 이름이면 다른 화면으로 본다", () => {
  const field = { ref: "e1", role: "textbox", name: "Name", value: "mine" };
  const read = (search: string, value: string) =>
    newKeyPage({ url: url + search, elements: [{ ...field, value }, button] }, button)!;
  const approved = read("?project=a", "mine");
  expect(sameKeyPage(read("?project=a", "mine"), approved)).toBe(true);
  expect(sameKeyPage(read("?project=b", "mine"), approved)).toBe(false);
  expect(sameKeyPage(read("?project=a", "other"), approved)).toBe(false);
});

it("직접 만든 목록에서 고른 권한도 카드에 보이고, 바뀌면 다른 화면으로 본다", () => {
  const read = (picked: string) => {
    const options = ["Read", "Admin"].map((name, index) => ({
      ref: `e${index + 1}`,
      role: "option",
      name,
    }));
    const tree = options
      .map(
        ({ ref, name }) =>
          `  - option "${name}" [${name === picked ? "selected, " : ""}ref=${ref}]`,
      )
      .join("\n");
    return newKeyPage({ url, tree, elements: [...options, button] }, button)!;
  };
  expect(read("Read").selected).toEqual(["Read"]);
  expect(sameKeyPage(read("Admin"), read("Read"))).toBe(false);
});
