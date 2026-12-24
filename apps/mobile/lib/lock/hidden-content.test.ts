import { deferred } from "@rakazo/core/test-async";
import { beforeEach, expect, it, vi } from "vitest";
import { registerPushToken } from "../notifications/push";
import { hiddenContentMayShow } from "./hidden-content";

const phone = vi.hoisted(() => ({ shown: false }));
vi.mock("./app-lock", () => ({ notificationContentShown: () => phone.shown }));
vi.mock("../notifications/push", () => ({ registerPushToken: vi.fn() }));

beforeEach(() => {
  phone.shown = false;
});

it.each([
  ["앱이 직접 그리는 푸시로 바뀌었으면 거짓", true, false],
  ["시스템이 그리는 푸시가 남았을 수 있으면 참", false, true],
])("%s", async (_, drawnByApp, mayShow) => {
  vi.mocked(registerPushToken).mockResolvedValue(drawnByApp);
  expect(await hiddenContentMayShow()).toBe(mayShow);
});

it("서버의 답을 기다리는 사이 다시 보이게 했으면 거짓", async () => {
  const answer = deferred<boolean>();
  vi.mocked(registerPushToken).mockReturnValue(answer.promise);
  const mayShow = hiddenContentMayShow();
  phone.shown = true;
  answer.resolve(false);
  expect(await mayShow).toBe(false);
});
