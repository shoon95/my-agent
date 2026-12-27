import type { BrowserSnapshotNode } from "@rakazo/adapter-kit";

/** 키를 읽는 데 쓰는 화면의 일부. 이 글자는 서버 안에서만 쓰고 모델에 넘기지 않는다. */
type Page = { url: string; tree?: string; elements?: BrowserSnapshotNode[] };

/** 승인 카드가 보여 주고, 누르기 직전에 다시 견줄 화면의 상태. */
export type NewKeyPage = {
  origin: string;
  button: string;
  /** 화면에서 지금 켜져 있는 칸과 고른 값. */
  selected: string[];
  /** 화면이 길어 `selected`가 전부가 아닐 수 있다. */
  partial: boolean;
};

const MAX_SELECTED = 40;
const CHECKABLE = new Set(["checkbox", "radio", "switch", "menuitemcheckbox", "menuitemradio"]);
const PRESSABLE = new Set(["button", "link", "menuitem"]);
// 단어 전체가 키 모양일 때만 읽는다. 줄여 보여 준 값("sk-ab…", "sk-ab...yz")과 주소는 맞지 않는다.
const KEY = /^(?:\d+:)?(?=[^\d]*\d)(?=[^A-Za-z]*[A-Za-z])(?!.*\.\.)[A-Za-z0-9_\-.~+/=|]{16,512}$/;
const TEXT_CUT = /^\[page text: showing first (\d+) of \d+ characters\]$/;

/** 화면에 보이는 키 모양의 값들. */
export function keysOn(page: Page): Set<string> {
  const lines = (page.tree ?? "").split("\n");
  let head = 0;
  let cut: number | undefined;
  while (lines[head]?.startsWith("[controls: ") || TEXT_CUT.test(lines[head] ?? "")) {
    const found = TEXT_CUT.exec(lines[head]!);
    if (found) cut = Number(found[1]);
    head += 1;
  }
  const rest = [...lines.slice(head).join("\n")];
  const text = rest.slice(0, cut).join("");
  // 잘린 본문의 마지막 단어는 키의 앞부분일 수 있어 버린다.
  const words = (cut === undefined ? text : text.replace(/\S*$/, "")).split(/[\s"'`<>()[\]{},;]+/);
  for (const { value } of page.elements ?? []) if (value) words.push(value.trim());
  return new Set(words.filter((word) => KEY.test(word) && !/^[/.]/.test(word)));
}

/** `before`에 없던 키. `startsWith`가 있으면 그렇게 시작하는 값만 본다. */
export function newKeys(before: Set<string>, page: Page, startsWith = ""): string[] {
  return [...keysOn(page)].filter((key) => !before.has(key) && key.startsWith(startsWith));
}

/** 누를 단추. ref가 바뀌었으면 같은 이름이 하나뿐일 때만 그것으로 본다. */
export function keyButton(page: Page, ref: string, name?: string): BrowserSnapshotNode | undefined {
  const buttons = (page.elements ?? []).filter((item) => PRESSABLE.has(item.role));
  const same = buttons.find((item) => item.ref === ref && (name ?? item.name) === item.name);
  if (same || name === undefined) return same;
  const named = buttons.filter((item) => item.name === name);
  return named.length === 1 ? named[0] : undefined;
}

/** 화면을 승인 카드에 쓸 모양으로 줄인다. HTTPS 화면이 아니면 없다. */
export function newKeyPage(page: Page, button: BrowserSnapshotNode): NewKeyPage | undefined {
  const url = URL.parse(page.url);
  if (url?.protocol !== "https:") return undefined;
  const selected = (page.elements ?? []).flatMap((item) => {
    if (CHECKABLE.has(item.role) && item.value === "checked") return [item.name || "?"];
    const chosen = (item.options ?? []).filter((option) => option.selected);
    return chosen.map((option) => (item.name ? `${item.name}: ${option.label}` : option.label));
  });
  return {
    origin: url.origin,
    button: button.name,
    selected: selected.slice(0, MAX_SELECTED).map((text) => text.replace(/\s+/g, " ").trim()),
    partial: selected.length > MAX_SELECTED || /^\[controls: showing /m.test(page.tree ?? ""),
  };
}

export function sameKeyPage(left: NewKeyPage, right: NewKeyPage): boolean {
  return (
    left.origin === right.origin &&
    left.button === right.button &&
    left.partial === right.partial &&
    JSON.stringify(left.selected) === JSON.stringify(right.selected)
  );
}
