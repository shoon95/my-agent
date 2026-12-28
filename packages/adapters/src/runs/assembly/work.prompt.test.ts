import { expect, it } from "vitest";
import { workInstruction } from "./work.prompt.js";

const without = (...names: string[]) => workInstruction((name) => !names.includes(name));

it("leaves the ask to the app's card only where browser_act can show one", () => {
  expect(without()).toContain("press that button alone in its own call without asking in chat");
  expect(without("browser_act")).not.toContain("without asking in chat");
});

it("takes a login in chat first and names only the tools a run has", () => {
  const all = without();
  expect(all).toContain("open that one step with request_takeover or request_secret");
  expect(all.indexOf("request_secret login card")).toBeLessThan(
    all.indexOf("Use request_takeover only for what a card cannot do"),
  );
  // 비밀번호를 다시 묻는 화면(네이버 "비밀번호 재확인")도 화면을 넘기지 않고 저장한 로그인으로 친다.
  expect(all).toContain("When a site asks for the password again");
  // 휴대폰 승인을 로그인할 때마다 되풀이하지 않게, 승인받기 전에 이 브라우저를 기억하게 한다.
  expect(all).toContain("lets it skip 2-step verification next time");
  expect(all).toContain("Leave those off on a bank or payment site");
  expect(without("request_takeover")).not.toContain("request_takeover");
  expect(without("request_secret")).toContain("hand over that step alone with request_takeover");
  expect(without("request_takeover", "request_secret", "ask_user")).not.toMatch(
    /request_takeover|request_secret|ask_user|sign-in is where/,
  );
});
