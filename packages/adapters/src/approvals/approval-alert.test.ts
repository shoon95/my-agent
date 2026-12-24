import { describe, expect, it } from "vitest";
import { koreanToolName, waitingAlert } from "./approval-alert.js";

type Said = Parameters<typeof waitingAlert> extends [unknown, ...infer Rest] ? Rest : never;

describe("waitingAlert", () => {
  const alert = async (findUnique: () => Promise<{ locale: string | null }>, ...said: Said) => {
    const deps = { prisma: { user: { findUnique } } } as never;
    const ctx = { deps, run: { userId: "user" }, bot: { name: "Haru" } };
    const { title, body } = await waitingAlert(ctx, ...said);
    return `${title} / ${body}`;
  };
  const speaks = (locale: string | null) => async () => ({ locale });

  it("says in Korean what the bot waits for, and keeps what the bot said", async () => {
    const korean = speaks("ko-KR");
    expect(await alert(korean, "answer", "Which?")).toBe("Haru: 답변을 기다려요 / Which?");
    expect(await alert(korean, "screen", "Sign in")).toBe("Haru: 화면에서 해 주세요 / Sign in");
    const approval = (tool: string) =>
      alert(speaks("ko"), "approval", "Gmail send email", koreanToolName(tool));
    expect(await approval("send_mac_message")).toBe("Haru 승인 요청 / 메시지 보내기");
    expect(await approval("MULTI_EXECUTE")).toBe("Haru 승인 요청 / Gmail send email");
  });

  it("speaks English to everyone else, and when the language cannot be read", async () => {
    const offline = async () => {
      throw new Error("offline");
    };
    for (const reads of [speaks("en-US"), speaks("ja"), speaks(null), offline]) {
      expect(await alert(reads, "approval", "Shell", "명령")).toBe("Haru needs approval / Shell");
      expect(await alert(reads, "answer", "Which?")).toBe("Haru needs an answer / Which?");
      expect(await alert(reads, "screen", "Go")).toBe("Haru needs you on the screen / Go");
    }
  });
});
