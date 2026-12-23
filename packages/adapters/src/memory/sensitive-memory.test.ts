import { describe, expect, it } from "vitest";
import { hideFromMemory, memoryRefusal } from "./sensitive-memory.js";

// Synthetic numbers throughout.
describe("what memory refuses", () => {
  it.each([
    "계좌번호: 110-123-456789",
    "월급 계좌(신한) 110123456789",
    "국민은행 홍길동 123456-04-123456",
    "카카오뱅크 3333-01-1234567",
    "신한 110-123-456789",
    "110-123-456789 (농협)",
    "Bank account number is 110-123-456789",
    "월급 계좌: 신한은행 110\u2011123\u2011456789",
    "월급 계좌: 신한은행 110–123–456789",
    "월급 계좌: 신한은행 110 123 456789",
    "110 123 456789 신한 홍길동",
    "계좌번호는 1002 123 456789야",
    "월급 계좌번호\n110-123-456789",
    "계좌번호:\n110123456789",
    "신한은행 110 123 456789 50000원 보내기",
    "신한은행 110 123 456789 50000 보내기",
    "월급은 신한은행 110123456789로 받음",
    "카카오뱅크 3333011234567",
    "신한 110123456789 홍길동",
    "110123456789 국민은행",
  ])("takes %s for a bank account", (text) => {
    expect(memoryRefusal(text, false)).toContain("bank account numbers");
    expect(memoryRefusal(text, true)).toBeUndefined();
    expect(hideFromMemory(text)).toMatch(/^\D*\[redacted\](?: 50000)?\D*$/);
  });

  it.each([
    "판교로 이사함",
    "채식을 하고 고수는 안 먹음",
    "우리은행 10층에서 일함",
    "통장 잔액 알림은 매달 25일",
    "국민은행 역삼지점 02-1234-5678",
    "계좌 이체 알림은 010-1234-5678로",
    "계좌 이체 알림은 01012345678로 받음",
    "계좌 이체 알림은 010 1234 5678로 받음",
    "국민은행 담당자 김민수 +82-10-1234-5678",
    "하나은행 0507-1234-5678 예약",
    "고객번호 1234-5678-90 우리집 도시가스",
    "고객번호: 1234-5678-90 우리 도시가스",
    "1234-5678-90 우리집 도시가스",
    "국민은행 01012345678 김민수",
    "신한은행 20261222093000 입금",
    "우리 매장 접수 12345678901",
    "통장 잔액 1234567890원",
    "신한은행 2026-12-22 1500000 입금",
    "신한은행 2026 12 22 50000",
    "하나은행 3500 12000 45000",
    "국민은행에서 2026 12 22 14 30에 상담",
    "계좌 거래 20261222093000",
    "비번은 14:00부터 이틀",
    "기업 123-45-67890",
    "하나 2026-12-22",
    "주문번호 20261222-0001234",
    "Desk phone extension 5829, locker 3391",
    "Weekly report every Thursday by 16:00",
  ])("keeps the everyday fact %s", (text) => {
    expect(memoryRefusal(text, false)).toBeUndefined();
    expect(hideFromMemory(text)).toBe(text);
  });

  it("names every kind that has to go, and no value", () => {
    const text = "여권번호 M12345678, 계좌 110-123-456789";
    const refusal = memoryRefusal(text, false)!;
    expect(refusal).toContain("passport numbers, bank account numbers only when");
    expect(refusal).not.toMatch(/M12345678|110-123/);
    // One that is never kept decides the answer, so asking again cannot save the rest with it.
    const mixed = memoryRefusal(`${text}, 비밀번호: 2580*`, true)!;
    expect(mixed).toContain("never keeps passwords");
    expect(mixed).not.toContain("2580");
  });

  it("lets a number the document already holds stay, but not a new one beside it", () => {
    const saved = "여권번호 M12345678 (saved 2026-01-05)";
    expect(memoryRefusal("여권번호 M12345678, 2030년 만료", false, saved)).toBeUndefined();
    expect(memoryRefusal("여권번호 M87654321", false, saved)).toBeDefined();
    expect(
      memoryRefusal("월급 계좌 신한 110-123-456789", false, "신한 110 123 456789"),
    ).toBeUndefined();
  });
});
