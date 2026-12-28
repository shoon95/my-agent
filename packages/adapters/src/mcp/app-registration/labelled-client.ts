import type { KeyPage } from "../../secrets/new-key/new-key-page.js";
import { pageText } from "../../secrets/new-key/new-key-page.js";

/** 화면에서 읽은 앱 번호와 비밀 값. */
export type ClientValues = { ids: ReadonlySet<string>; secrets: ReadonlySet<string> };

// 앞의 이름표로 찾으면 뒤는 보지 않는다. 앱 번호와 클라이언트 ID를 따로 보여 주는 서비스가 있다.
const ID_LABELS = [
  /^(?:oauth\s*(?:2\.0\s*)?)?client[\s_-]*(?:id|identifier)\b|^클라이언트\s*(?:id\b|아이디)/i,
  /^(?:consumer|api)\s*key\b|^app(?:lication)?[\s_-]*(?:id|key)\b|^앱\s*(?:id\b|아이디|키)/i,
];
const SECRET_LABELS = [
  /^(?:oauth\s*(?:2\.0\s*)?)?client[\s_-]*secret\b|^클라이언트\s*(?:보안\s*비밀|시크릿|비밀)/i,
  /^(?:consumer|api|app(?:lication)?)[\s_-]*secret\b|^secret(?:\s*key)?\b|^(?:앱\s*)?시크릿/i,
];
// 가리거나 줄여 보여 준 값("••••", "ab12…")은 맞지 않는다.
const ID = /^(?=.*\d)(?!.*\.\.)[A-Za-z0-9_\-.~:]{6,200}$/;
const SECRET = /^(?=.*\d)(?!.*\.\.)[A-Za-z0-9_\-.~+/=:|]{16,512}$/;
/** 값의 모양이지만 값이 아닌 것: 주소, 경로, 날짜, 시각, 규격 이름. */
const NOT_VALUE = /^(?:https?:|\/|\d{4}-\d\d-\d\d|\d{1,2}:\d\d|oauth)/i;
/** 이름표와 값 사이에 설명이나 단추가 낄 수 있는 줄의 수. */
const LINES_TO_VALUE = 3;

const linesOf = (page: KeyPage) =>
  pageText(page)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

/** 앱 하나의 화면인지. 앱 번호와 비밀 값의 이름표가 둘 다 있다. */
export function showsClient(page: KeyPage): boolean {
  const names = [...linesOf(page), ...(page.elements ?? []).map(({ name }) => name.trim())];
  return [ID_LABELS, SECRET_LABELS].every((labels) =>
    names.some((name) => labels.some((label) => label.test(name))),
  );
}

function valuesAt(page: KeyPage, labels: RegExp[], shape: RegExp): Set<string> {
  const every = [...ID_LABELS, ...SECRET_LABELS];
  const lines = linesOf(page);
  const isValue = (word: string) => shape.test(word) && !NOT_VALUE.test(word);
  const valueIn = (text: string) =>
    text
      .split(/[\s"'`<>()[\]{},;]+/)
      .map((word) => word.replace(/^:+/, ""))
      .find(isValue);
  for (const label of labels) {
    const found = new Set<string>();
    for (const [at, line] of lines.entries()) {
      if (!label.test(line)) continue;
      const after = lines.slice(at + 1, at + 1 + LINES_TO_VALUE);
      const next = after.findIndex((item) => every.some((other) => other.test(item)));
      const near = next < 0 ? after : after.slice(0, next);
      // 설명 속의 낱말보다 한 줄을 다 차지한 값이 먼저다.
      const value =
        valueIn(line.replace(label, "")) ??
        near.find(isValue) ??
        near.map(valueIn).find((word) => word !== undefined);
      if (value) found.add(value);
    }
    for (const { name, value } of page.elements ?? [])
      if (value && label.test(name.trim()) && isValue(value.trim())) found.add(value.trim());
    if (found.size) return found;
  }
  return new Set();
}

/** 값의 모양을 모르는 서비스의 화면에서, 이름표 옆의 앱 번호와 비밀 값을 읽는다. */
export function labelledClient(page: KeyPage): ClientValues {
  return {
    ids: valuesAt(page, ID_LABELS, ID),
    secrets: valuesAt(page, SECRET_LABELS, SECRET),
  };
}
