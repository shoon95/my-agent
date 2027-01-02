import { i18n } from "@lingui/core";
import { BUILTIN_TOOL_NAMES } from "@rakazo/contracts";
import { approvalRuleChoices, BOT_TEMPLATES, MCP_SOURCE_PRESETS } from "@rakazo/core";
import { afterEach, describe, expect, it } from "vitest";
import { approvalRuleTitle, localizedRuleChoices } from "./approval-action.js";
import {
  catalogDescription,
  KOREAN_DESCRIPTIONS,
  KOREAN_SKILLS,
  KOREAN_TEMPLATE_PARTS,
  KOREAN_TOOL_NAMES,
  skillDisplay,
} from "./korean-catalog.js";

const use = (locale: string) => i18n.loadAndActivate({ locale, messages: {} });
afterEach(() => use("en"));

const rule = (matchValue: string) =>
  ({ effect: "deny", matchKind: "tool", matchValue }) as Parameters<typeof approvalRuleTitle>[0];

describe("빠진 한국어가 없다 (빠졌으면 korean-catalog.ts에 넣는다)", () => {
  it("봇 템플릿이 더하는 스킬과 자동 실행", () => {
    const names = BOT_TEMPLATES.flatMap((item) => [...item.skills, ...item.routines]);
    expect(names.map(({ name }) => name).filter((name) => !KOREAN_TEMPLATE_PARTS[name])).toEqual(
      [],
    );
  });

  it("기본 도구", () => {
    expect(BUILTIN_TOOL_NAMES.filter((name) => !KOREAN_TOOL_NAMES[name])).toEqual([]);
    const names = Object.values(KOREAN_TOOL_NAMES);
    expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
  });
  it("앱 연동 설명", () => {
    expect(
      MCP_SOURCE_PRESETS.map(({ description }) => description).filter(
        (description) => description && !KOREAN_DESCRIPTIONS[description],
      ),
    ).toEqual([]);
  });
});

describe("한국어 화면", () => {
  it("규칙과 고르는 목록에 같은 한국어 이름을 가나다순으로 보여 준다", () => {
    use("ko");
    expect(approvalRuleTitle(rule("send_email"))).toBe("이메일 보내기");
    const choices = localizedRuleChoices(approvalRuleChoices([]));
    expect(choices.find(({ matchValue }) => matchValue === "send_email")?.label).toBe(
      "이메일 보내기",
    );
    const labels = choices.map(({ label }) => label);
    expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b, "ko")));
  });
  it("모르는 도구, 앱, 직접 만든 스킬은 받은 그대로 둔다", () => {
    use("ko");
    const routine = rule('routine-tool/["schedule_update","routine-1"]');
    expect(approvalRuleTitle({ ...routine, routine: { name: "아침 뉴스" } })).toBe(
      "예약 수정 · 아침 뉴스",
    );
    expect(approvalRuleTitle(rule("my_tool"))).toBe("My tool");
    expect(catalogDescription("Something new")).toBe("Something new");
    const [description] = Object.keys(KOREAN_SKILLS);
    for (const source of ["user", "plugin"]) {
      const copied = { name: "내 질문 스킬", description: description!, source };
      expect(skillDisplay(copied)).toBe(copied);
    }
    expect(skillDisplay({ name: "x", description: description!, source: "builtin" })).toBe(
      KOREAN_SKILLS[description!],
    );
    const odd = { name: "x", description: "toString", source: "builtin" };
    expect(skillDisplay(odd)).toBe(odd);
  });
});

it("다른 언어에서는 바꾸지 않는다", () => {
  use("de");
  expect(approvalRuleTitle(rule("send_email"))).toBe("Send email");
  expect(catalogDescription("Search the web")).toBe("Search the web");
});
