import { expect, it } from "vitest";
import { repairTables } from "./repair-tables";

const TABLE = "| 날짜 | 시간 |\n|---|---|\n| 12/29 | 없음 |";
const indent = (text: string, by: string) => by + text.replaceAll("\n", `\n${by}`);

it.each([
  ["굵은 제목", `**남은 일정**\n${TABLE}\n\n끝`, `**남은 일정**\n\n${TABLE}\n\n끝`],
  ["두 줄 글", `가\n나\n${TABLE}`, `가\n나\n\n${TABLE}`],
  [
    "바깥 줄 없는 표",
    "제목\n날짜 | 시간\n--- | :-:\n1 | 2",
    "제목\n\n날짜 | 시간\n--- | :-:\n1 | 2",
  ],
  ["목록 안", `1. 항목\n${indent(TABLE, "   ")}`, `1. 항목\n\n${indent(TABLE, "   ")}`],
  ["인용 안", `> 제목\n${indent(TABLE, "> ")}`, `> 제목\n>\n${indent(TABLE, "> ")}`],
])("%s 바로 다음 줄의 표 앞에 빈 줄을 넣는다", (_, source, repaired) => {
  expect(repairTables(source)).toBe(repaired);
  expect(repairTables(repaired)).toBe(repaired);
});

it("표 바로 다음 줄에 이어 쓴 글을 표에서 떼어 낸다", () => {
  expect(repairTables(`${TABLE}\n다음 주도 볼까요?`)).toBe(`${TABLE}\n\n다음 주도 볼까요?`);
});

it("한 칸짜리 표 바로 다음 줄의 글도 떼어 낸다", () => {
  const table = "| 할 일 |\n|---|\n| 전화하기 |";
  expect(repairTables(`${table}\n더 볼까요?`)).toBe(`${table}\n\n더 볼까요?`);
});

it("윈도우 줄바꿈으로 쓴 표도 고친다", () => {
  expect(repairTables(`제목\n${TABLE}`.replaceAll("\n", "\r\n"))).toBe(`제목\n\n${TABLE}`);
});

it("구분 줄의 칸 수를 제목 줄에 맞춘다", () => {
  expect(repairTables("| a | b |\n|:-:|---|---|\n| 1 | 2 |")).toBe(
    "| a | b |\n|:-:|---|\n| 1 | 2 |",
  );
  expect(repairTables("| a | b \\| c | d |\n|---|\n| 1 | 2 | 3 |")).toBe(
    "| a | b \\| c | d |\n|---|---|---|\n| 1 | 2 | 3 |",
  );
});

it.each([
  ["제대로 쓴 표", `제목\n\n${TABLE}\n\n끝`],
  ["코드 칸", `\`\`\`md\n제목\n${TABLE}\n끝\n\`\`\``],
  ["닫히지 않은 코드 칸", `~~~\n제목\n${TABLE}`],
  ["목록 안의 코드 칸", `- 예시\n  \`\`\`\n  제목\n${indent(TABLE, "  ")}\n  \`\`\``],
  ["들여 쓴 코드", "예시\n\n    제목\n    | A | B |\n    |---|\n    | 1 | 2 |\n    끝"],
  ["탭으로 들여 쓴 코드", "예시\n\n\t| A | B |\n\t|---|"],
  ["목록 안의 들여 쓴 코드", "- 예시\n\n      | A | B |\n      |---|"],
  ["인용 표시가 든 코드 칸", "```\n> ```\n제목\n| A | B |\n|---|\n```"],
  ["목록 표시가 든 코드 칸", "```\n- ```\n제목\n| A | B |\n|---|\n```"],
  ["들여 쓴 코드로 시작한 항목", "-     예시\n      | A | B |\n      |---|"],
  ["목록 표시로 시작하는 코드 항목", "-     - | A | B |\n        |---|"],
  ["인용 표시가 든 목록 안의 코드 칸", "- 예시\n  ```md\n  > 인용\n  | A | B |\n  |---|\n  ```"],
  ["밑줄 제목", "가 | 나\n---\n다"],
  ["구분 줄이 없는 글", "가 | 나\n다 | 라"],
  ["표 안의 구분 줄", `${TABLE}\n|---|---|\n| 1 | 2 |`],
  ["윈도우 줄바꿈", `${TABLE}\n\n끝`.replaceAll("\n", "\r\n")],
])("%s은 그대로 둔다", (_, source) => {
  expect(repairTables(source)).toBe(source);
});

it.each([
  [
    "번호 목록",
    `1. 비교\n${indent(TABLE, "   ")}\n   이상이에요.\n2. 다음`,
    `1. 비교\n\n${TABLE}\n\n이상이에요.\n\n2. 다음`,
  ],
  [
    "겹친 목록",
    `- 가\n  - 나\n\n${indent(TABLE, "    ")}\n\n    설명\n  - 다\n- 라`,
    `- 가\n  - 나\n\n${TABLE}\n\n설명\n\n- 다\n- 라`,
  ],
  ["표로 시작한 항목", `- ${TABLE.replaceAll("\n", "\n  ")}\n- 다음`, `${TABLE}\n\n- 다음`],
  ["인용 안의 목록", `> - 가\n>\n${indent(TABLE, ">   ")}`, `> - 가\n>\n${indent(TABLE, "> ")}`],
])("폰에서는 %s의 표를 목록 밖으로 꺼낸다", (_, source, lifted) => {
  expect(repairTables(source, { liftFromLists: true })).toBe(lifted);
});

it.each([
  ["목록이 끝난 뒤의 표", `- 가\n\n끝\n\n${TABLE}`],
  ["목록 없이 들여 쓴 코드", `예시\n\n${indent(TABLE, "    ")}`],
  ["목록 안의 코드 칸", `- 예시\n\n  \`\`\`\n${indent(TABLE, "  ")}\n  \`\`\``],
])("폰에서도 %s은 그대로 둔다", (_, source) => {
  expect(repairTables(source, { liftFromLists: true })).toBe(source);
});

it("목록이나 인용이 끝나며 닫힌 코드 칸 뒤의 표는 고친다", () => {
  for (const opened of ["- ```\n  코드", "> ```\n> 코드"]) {
    expect(repairTables(`${opened}\n제목\n${TABLE}`)).toBe(`${opened}\n제목\n\n${TABLE}`);
  }
});

it("꺼낸 표 뒤에 이어지는 코드의 탭을 바꾸지 않는다", () => {
  expect(
    repairTables(`- 가\n\n${indent(TABLE, "  ")}\n\n  \`\`\`make\n  \ta:\n\t\tb\n  \`\`\``, {
      liftFromLists: true,
    }),
  ).toBe(`- 가\n\n${TABLE}\n\n\`\`\`make\n\ta:\n  \tb\n\`\`\``);
});

it("목록 표시 뒤의 탭은 다음 네 칸 자리까지로 센다", () => {
  expect(repairTables(`-\t예시\n\n${indent(TABLE, "    ")}`, { liftFromLists: true })).toBe(
    `-\t예시\n\n${TABLE}`,
  );
});

it("인용 안에서 꺼낸 표 뒤의 코드도 탭의 너비를 인용 표시부터 센다", () => {
  const code = ">   ```\n> \t\tb\n>   ```";
  expect(
    repairTables(`> - 가\n>\n${indent(TABLE, ">   ")}\n>\n${code}`, { liftFromLists: true }),
  ).toBe(`> - 가\n>\n${indent(TABLE, "> ")}\n>\n> \`\`\`\n> \tb\n> \`\`\``);
});

it("꺼낸 표 뒤의 들여 쓴 코드는 탭으로 써도 네 칸을 지킨다", () => {
  const source = `> - 가\n>\n${indent(TABLE, ">   ")}\n>\n> \t\t코드`;
  expect(repairTables(source, { liftFromLists: true })).toBe(
    `> - 가\n>\n${indent(TABLE, "> ")}\n>\n>     코드`,
  );
  const make = `- 가\n\n${indent(TABLE, "  ")}\n\n      a:\n      \tb`;
  expect(repairTables(make, { liftFromLists: true })).toBe(`- 가\n\n${TABLE}\n\n    a:\n    \tb`);
});
