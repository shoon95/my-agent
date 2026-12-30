import type { RoutineWatch } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import {
  koreanFailuresPaused,
  koreanWatchPaused,
  koreanWatchQuiet,
  koreanWatchRetrying,
} from "./routine-notice-words.js";

const watch = (kind: RoutineWatch["kind"]) => ({ kind, everyMinutes: 10 }) as RoutineWatch;

describe("자동 실행 안내의 한국어", () => {
  it("지켜보는 것마다 멈춘 까닭을 다르게 말하고, 영어를 섞지 않는다", () => {
    const kinds = ["command", "http", "restock", "tool"] as const;
    const said = kinds.map((kind) => koreanWatchPaused("풋살", watch(kind)));
    expect(new Set(said).size).toBe(kinds.length);
    for (const text of [...said, koreanWatchPaused("풋살", null)])
      expect(text).not.toMatch(/[a-z]/i);
  });

  it("잇따라 실패했으면 사용자가 할 일을 함께 말한다", () => {
    expect(koreanFailuresPaused("풋살", 5, "connection")).toContain(
      "5번 잇따라 실패했어요. 설정의 AI 모델에서 연결을 확인해 주세요.",
    );
    expect(koreanFailuresPaused("풋살", 5, undefined)).toContain("5번 잇따라 실패했어요.\n\n");
  });

  it("시스템 안내에는 꾸밈 표시를 쓰지 않는다", () => {
    expect(koreanWatchRetrying("풋살", watch("http"))).toBe(
      '"풋살" 자동 실행: 지켜보던 주소에서 새 소식을 확인하지 못했어요. 계속 확인할게요.',
    );
    expect(koreanWatchQuiet("풋살", false)).toBe('"풋살" 자동 실행: 새 소식이 없어요.');
  });
});
