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
/** 비밀 값일 수 있는 말의 길이. 짧으면 글자와 숫자나 대소문자가 뒤섞인 말만 가려, 설명의 낱말까지 가리지 않는다. */
const MIN_SECRET = 6;
const LONG_WORD = 16;
/** 한 줄에 말이 이만큼뿐이면 설명이 아니라 값과 단추로 본다. 글자로만 된 비밀 값도 이만큼 길면 가린다. */
const FEW_WORDS = 2;
const LONE_WORD = 8;
/** 이름표 옆의 단추와 안내에 흔한 낱말. 가리면 봇이 단추를 찾지 못한다. */
const PLAIN_WORD =
  /^(?:(?:re)?generated?|continue|register|download|clipboard|created|applications?|integrations?|credentials?|permissions?|description|settings|redirect|callback|authorized|documentation)[.,]?$/i;
const MIXED = /^(?=.*\d)(?=.*[A-Za-z])|[a-z][A-Z].*[a-z][A-Z]/;
/** 도우미가 화면의 글자에 칸의 값을 줄여 적는 길이. */
const SHOWN_VALUE = 100;
/** 값의 모양이지만 값이 아닌 것: 주소, 경로, 날짜, 시각, 규격 이름. */
const NOT_VALUE = /^(?:https?:|\d{4}-\d\d-\d\d|\d{1,2}:\d\d|oauth)/i;
/** 소문자로만 된 경로. base64로 적은 비밀 값도 /로 시작할 수 있다. */
const PATH = /^(?:\/[a-z0-9_.-]+)+\/?$/;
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

const isNote = (word: string) => NOT_VALUE.test(word) || PATH.test(word);
const wordsOf = (text: string) =>
  text.split(/[\s"'`<>()[\]{},;]+/).map((word) => word.replace(/^:+/, ""));

/** 이름표마다, 같은 줄의 나머지와 다음 이름표 전까지의 몇 줄. 입력칸의 값은 따로 준다. */
function besideLabel(page: KeyPage, label: RegExp) {
  const every = [...ID_LABELS, ...SECRET_LABELS];
  const lines = linesOf(page);
  const texts = lines.flatMap((line, at) => {
    if (!label.test(line)) return [];
    const after = lines.slice(at + 1, at + 1 + LINES_TO_VALUE);
    const next = after.findIndex((item) => every.some((other) => other.test(item)));
    return [[line.replace(label, ""), ...(next < 0 ? after : after.slice(0, next))]];
  });
  const fields = (page.elements ?? []).flatMap(({ name, value }) =>
    value && label.test(name.trim()) ? [value.trim()] : [],
  );
  return { texts, fields };
}

function valuesAt(page: KeyPage, labels: RegExp[], shape: RegExp): Set<string> {
  const isValue = (word: string) => shape.test(word) && !isNote(word);
  const valueIn = (text: string) => wordsOf(text).find(isValue);
  for (const label of labels) {
    const { texts, fields } = besideLabel(page, label);
    // 입력칸에는 값만 있으므로, 일부만 맞으면 잘못된 값이다.
    const found = new Set(fields.filter(isValue));
    for (const [first = "", ...near] of texts) {
      // 설명 속의 낱말보다 한 줄을 다 차지한 값이 먼저다.
      const value =
        valueIn(first) ??
        near.find(isValue) ??
        near.map(valueIn).find((word) => word !== undefined);
      if (value) found.add(value);
    }
    if (found.size) return found;
  }
  return new Set();
}

/** 봇에게 가릴, 비밀 값일 수 있는 말 모두. 저장할 값을 고를 때와 달리 확실하지 않아도 가린다. */
export function shownSecrets(page: KeyPage): string[] {
  const shown = SECRET_LABELS.flatMap((label) => {
    const { texts, fields } = besideLabel(page, label);
    const lines = texts.flat();
    // 복사 단추나 안내가 이름표와 값 사이나 값의 앞뒤에 낄 수 있고, 값이 단추 이름 안에 있을 수도 있다.
    // 비밀 값은 영문과 숫자, 기호로만 되어 있으므로 그 밖의 글자에서 나눈다.
    const alone = lines.flatMap((line) => {
      const all = line
        .split(/[^\x21-\x7e]+/)
        .map((word) => word.replace(/^:+/, ""))
        .filter(Boolean);
      const long = all.filter(
        (word) => word.length >= LONE_WORD && !isNote(word) && !PLAIN_WORD.test(word),
      );
      return all.length <= FEW_WORDS ? long : long.slice(0, 1);
    });
    // 구분 문자로 나눈 말과 나누지 않은 말을 모두 본다. 어떤 글자가 들어 있는지는 따지지 않는다.
    const words = [...lines.flatMap(wordsOf), ...lines.flatMap((line) => line.split(/\s+/))];
    return [
      ...alone,
      // 비밀 값의 입력칸이면 모양과 상관없이 가린다. 너무 짧으면 다른 글까지 가려진다.
      ...fields
        .filter((value) => value.length >= MIN_SECRET)
        .flatMap((value) => [value, value.slice(0, SHOWN_VALUE)]),
      ...words.filter(
        (word) => word.length >= (MIXED.test(word) ? MIN_SECRET : LONG_WORD) && !isNote(word),
      ),
    ];
  });
  return [...new Set(shown)];
}

/** 값의 모양을 모르는 서비스의 화면에서, 이름표 옆의 앱 번호와 비밀 값을 읽는다. */
export function labelledClient(page: KeyPage): ClientValues {
  return {
    ids: valuesAt(page, ID_LABELS, ID),
    secrets: valuesAt(page, SECRET_LABELS, SECRET),
  };
}
