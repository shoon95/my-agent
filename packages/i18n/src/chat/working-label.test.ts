import { readdirSync, readFileSync } from "node:fs";
import { i18n } from "@lingui/core";
import type { ToolActivityStep, ToolActivityStepKind } from "@rakazo/contracts";
import { TOOL_ACTIVITY_STEP_KINDS } from "@rakazo/contracts";
import { afterEach, beforeEach, expect, it } from "vitest";
import { messages as ko } from "../../locales/ko/messages.po";
import { workingLabel } from "./working-label.js";

const locales = new URL("../../locales/", import.meta.url);
const step = (step: ToolActivityStep, text = "Using a_tool") => workingLabel({ text, step }, []);
/** Without the marks that keep a name's own direction to itself. */
const shown = (label: string) => label.replace(/[\u200e\u2068\u2069]/g, "");

beforeEach(() => i18n.loadAndActivate({ locale: "ko", messages: ko }));
afterEach(() => i18n.loadAndActivate({ locale: "en", messages: {} }));

const words: Record<ToolActivityStepKind, string> = {
  search: "웹 검색 중",
  web: "웹 페이지 보는 중",
  command: "명령 실행 중",
  yourComputer: "컴퓨터에서 작업 중",
  computer: "작업 중 · 컴퓨터",
  file: "작업 중 · 파일",
  memory: "작업 중 · 기억",
  skill: "작업 중 · 스킬",
  page: "작업 중 · 페이지",
  helper: "작업 중 · 보조 에이전트",
  bot: "작업 중 · 봇",
  group: "작업 중 · 그룹",
  space: "작업 중 · 스페이스",
  routine: "작업 중 · 자동 실행",
  mail: "작업 중 · 메일",
  calendar: "작업 중 · 캘린더",
  app: "작업 중",
  other: "작업 중",
};

it.each(TOOL_ACTIVITY_STEP_KINDS)("words a %s step in the app's language", (kind) => {
  expect(step({ kind })).toBe(words[kind]);
  expect(shown(step({ kind, name: "여행 팀" }))).toBe(`${words[kind]} · 여행 팀`);
});

it("names a connected app and its tool", () => {
  const app = "Gmail (회사)";
  expect(shown(step({ kind: "app", app }))).toBe("Gmail (회사)에서 작업 중");
  expect(shown(step({ kind: "app", app, name: "Search threads" }))).toBe(
    "Gmail (회사)에서 작업 중 · Search threads",
  );
});

it("keeps a name from turning the line around it", () => {
  expect(step({ kind: "app", app: "بريد", name: "\u202eevil" })).toBe(
    "\u200e\u2068بريد\u2069에서 작업 중 · \u2068\u202eevil\u2069",
  );
});

it("says only that a step it has no words for is at work", () => {
  expect(step({ kind: "from-a-newer-server" })).toBe("작업 중");
});

it("shows a line without a step as it was written", () => {
  expect(workingLabel({ text: " Searching the web " }, [])).toBe("Searching the web");
  expect(workingLabel({ text: "합계를 확인할게요." }, [])).toBe("합계를 확인할게요.");
});

it("falls back to the last step, and puts a retry first", () => {
  const live = [
    { id: "progress:run", blocks: [{ kind: "steps", steps: [{ label: "Shell", count: 1 }] }] },
  ] as Parameters<typeof workingLabel>[1];
  expect(workingLabel(undefined, live)).toBe("마지막 단계 · 명령");
  expect(workingLabel(undefined, live, "아침 소식")).toBe("아침 소식 실행 중…");
  expect(workingLabel({ text: "Retrying", modelRetry: true, step: { kind: "web" } }, live)).toBe(
    "모델 요청을 다시 시도하는 중…",
  );
});

it("keeps the server's fuller line in English, but not a tool's bare name", () => {
  i18n.loadAndActivate({ locale: "en", messages: {} });
  expect(step({ kind: "file" }, "Reading a file")).toBe("Reading a file");
  expect(step({ kind: "other" }, "Showing directions")).toBe("Showing directions");
  expect(step({ kind: "other" }, "Using get_current_location")).toBe("Working");
  expect(step({ kind: "mail" }, "Using send_email")).toBe("Working · Mail");
});

it.each(["Searching the web", "Browsing the web", "Running a command"])(
  "has %s in every language",
  (phrase) => {
    const told = readdirSync(locales).map((locale) => {
      const catalog = readFileSync(new URL(`${locale}/messages.po`, locales), "utf8");
      return catalog.split(`\nmsgid "${phrase}"\nmsgstr "`)[1]?.split('"')[0];
    });
    expect(told).not.toContain(undefined);
    expect(told).not.toContain("");
    // Only English has it as it is.
    expect(told.filter((text) => text === phrase)).toHaveLength(1);
  },
);
