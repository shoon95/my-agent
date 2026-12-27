// @vitest-environment jsdom
import { flush } from "@rakazo/core/test-async";
import * as SecureStore from "expo-secure-store";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { requestPersonal } from "../../lib/meetings/personal-api";
import { refreshBirthdays } from "../../lib/phone-data/birthdays";
import { queryClient } from "../../lib/query/query";
import { Birthdays } from "./Birthdays";

type Person = { name: string; day: string };
const { phone } = vi.hoisted(() => ({
  phone: { allowed: vi.fn(), birthdays: vi.fn() } as {
    allowed: ReturnType<typeof vi.fn>;
    birthdays?: ReturnType<typeof vi.fn>;
  },
}));
vi.mock("expo-modules-core", () => ({ requireOptionalNativeModule: () => phone }));
vi.mock("../../lib/api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("../../lib/settings/personal-server", () => ({ personalServer: () => true }));
vi.mock("../../lib/platform/app-foreground", () => ({ useAppForeground: () => true }));
vi.mock("../../lib/api/api", () => ({
  currentApiBase: () => "https://app.example.test",
  selectedSpaceId: () => "space-1",
  captureApiRequestContext: async () => ({}),
}));
vi.mock("../../lib/meetings/personal-api", () => ({
  ActionError: class extends Error {},
  requestPersonal: vi.fn(),
}));
type Switch = { label: string; detail: string; value: boolean; onChange: (on: boolean) => void };
vi.mock("../settings/settings-group", () => ({
  SettingsFooter: ({ children }: { children: string }) => createElement("p", {}, children),
  SettingsGroup: ({ footer, children }: { footer: string; children: React.ReactNode }) =>
    createElement("section", {}, children, footer),
  SettingsSwitch: ({ label, detail, value, onChange }: Switch) =>
    createElement(
      "div",
      {},
      createElement("button", { type: "button", onClick: () => onChange(!value) }, label),
      `${value ? "켬" : "끔"} ${detail}`,
    ),
}));

const people = [{ name: "가나", day: "05-03" }];
const more = [...people, { name: "다라", day: "12-31" }];
/** 개인 비서 서버. birthdays가 없으면 옛 서버다. */
let server: { today: string; birthdays?: { id: string; count: number } | null };
/** 켤 때의 번호는 폰이 새로 지으므로 적지 않는다. */
let sent: { people: Person[] | null; id?: string; on?: boolean }[];
let turns = 0;
const read = phone.birthdays!;
const root = createRoot(document.body.appendChild(document.createElement("div")));
const text = () => document.body.textContent;
const settle = async (start: () => void) => {
  await act(async () => start());
  await act(flush);
  await act(flush);
};
const show = () => settle(() => root.render(createElement(Birthdays, { key: ++turns })));
const press = () => settle(() => document.querySelector("button")?.click());
const refresh = (today: string, id = server.birthdays!.id) => {
  server.today = today;
  return refreshBirthdays(1, id, today);
};
/** 서버가 저장한 뒤에 답을 잃고, 그다음 요청은 서버에 닿지 않는다. */
const loseAnswer = () => {
  const answer = vi.mocked(requestPersonal).getMockImplementation()!;
  vi.mocked(requestPersonal).mockImplementation(async (...call) => {
    await answer(...call);
    if (call[2])
      vi.mocked(requestPersonal).mockImplementation(answer).mockRejectedValueOnce(Error("offline"));
    if (call[2]) throw Error("request");
    return { ...server };
  });
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  queryClient.clear();
  server = { today: "2026-12-24", birthdays: null };
  sent = [];
  phone.birthdays = read;
  phone.allowed.mockReset().mockResolvedValue(true);
  read.mockReset().mockResolvedValue(people);
  vi.mocked(requestPersonal).mockImplementation(async (_generation, _path, action) => {
    if (action) {
      const { people, id = "", on } = action as (typeof sent)[number];
      const known = id ? { people, id } : { people };
      sent.push(on ? { people, on } : known);
      if (on || !people) server.birthdays = people && { id, count: people.length };
    }
    return { ...server };
  });
});
afterEach(() => act(async () => root.render(null)));

it("켤 때만 권한을 묻고, 이름과 월·일을 한 번 보낸다. 끄면 서버에서 지운다", async () => {
  await show();
  expect(text()).toContain("끔 폰 연락처에 적힌 생일을 미리 알려 드려요.");
  expect(text()).toContain(
    "이름과 태어난 월일만 집 서버에 저장하고, AI 모델 회사로 보내지 않아요.",
  );
  expect(phone.allowed).not.toHaveBeenCalled();
  await press();
  expect(phone.allowed.mock.calls).toEqual([["contacts", true]]);
  expect(sent).toEqual([{ people, on: true }]);
  expect(text()).toContain("켬 1명의 생일을 알고 있어요.");
  await refresh("2026-12-24");
  expect(read).toHaveBeenCalledTimes(1);
  await press();
  expect(sent).toEqual([{ people, on: true }, { people: null }]);
  expect(text()).toContain("끔 ");
});

it("권한을 거절하면 읽지 않고, 폰 설정에서 켜는 길을 알려 준다", async () => {
  phone.allowed.mockResolvedValue(false);
  await show();
  await press();
  expect(text()).toContain("끔 연락처 권한이 꺼져 있어요. 폰의 설정 → 앱 → 이 앱 → 권한 → 연락처");
  expect(read).not.toHaveBeenCalled();
  expect(sent).toEqual([]);
  phone.allowed.mockResolvedValue(true);
  vi.mocked(requestPersonal).mockRejectedValueOnce(Error("request"));
  await press();
  expect(text()).toContain(
    "끔 바뀌었는지 확인하지 못했어요. 이 화면을 다시 열면 지금 상태가 보여요.",
  );
  read.mockResolvedValue([]);
  await press();
  expect(text()).toContain("켬 연락처에 적힌 생일이 없어요.");
});

it("오늘 화면을 열면 하루 한 번만 다시 보고, 달라졌을 때만 보낸다", async () => {
  await show();
  await press();
  const { id } = server.birthdays!;
  // 서버의 답을 기다리는 사이 다시 열어도 한 번만 본다.
  await Promise.all([refresh("2026-12-25"), refresh("2026-12-25")]);
  await refresh("2026-12-25");
  expect(read).toHaveBeenCalledTimes(2);
  expect(sent).toHaveLength(1);
  read.mockResolvedValue(more);
  await refresh("2026-12-25");
  expect(sent).toHaveLength(1);
  // 답을 받지 못했으면 서버에 무엇이 남았는지 모르니, 연락처가 처음으로 돌아갔어도 다음 날 보낸다.
  loseAnswer();
  await expect(refresh("2026-12-26")).rejects.toThrow("request");
  await expect(refresh("2026-12-27")).rejects.toThrow("offline");
  read.mockResolvedValue(people);
  await refresh("2026-12-27");
  await refresh("2026-12-28");
  expect(sent.slice(1)).toEqual([
    { people: more, id },
    { people, id },
  ]);
  // 권한을 거두면 묻지도 읽지도 않는다.
  phone.allowed.mockReset().mockResolvedValue(false);
  read.mockClear();
  await refresh("2026-12-29");
  expect(phone.allowed.mock.calls).toEqual([["contacts", false]]);
  // 다른 폰에서 켠 것이면 이 폰은 권한이 있어도 읽지 않는다.
  phone.allowed.mockClear().mockResolvedValue(true);
  await refresh("2026-12-30", "다른 폰");
  // 화면에 남은 옛 답으로 불러도, 그사이 다른 폰에서 켰거나 껐으면 읽지 않는다.
  for (const birthdays of [{ id: "다른 폰", count: 1 }, null]) {
    server.birthdays = birthdays;
    await refresh("2026-12-30", id);
  }
  expect(phone.allowed).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  // 읽지 않은 날은 본 것으로 치지 않는다.
  server.birthdays = { id, count: 1 };
  await refresh("2026-12-30");
  expect(read).toHaveBeenCalledTimes(1);
});

it("켜다 답을 잃어도 다른 폰의 생일을 지우지 않고, 다시 열면 실제 상태를 보이며 이어서 보낸다", async () => {
  await show();
  // 번호를 적지 못하면 보내지도 않는다.
  const full = vi.spyOn(SecureStore, "setItem").mockImplementation(() => {
    throw Error("full");
  });
  await press();
  full.mockRestore();
  expect(sent).toEqual([]);
  loseAnswer();
  await press();
  expect(text()).toContain(
    "끔 바뀌었는지 확인하지 못했어요. 이 화면을 다시 열면 지금 상태가 보여요.",
  );
  // 아직 서버에 닿지 않으면 전에 본 상태를 지금 상태처럼 보이지 않는다.
  vi.mocked(requestPersonal).mockRejectedValueOnce(Error("offline"));
  await show();
  expect(text()).toContain("끔 지금 상태를 확인하지 못했어요. 이 화면을 다시 열어 주세요.");
  await show();
  expect(text()).toContain("켬 1명의 생일을 알고 있어요.");
  const { id } = server.birthdays!;
  await refresh("2026-12-24");
  await refresh("2026-12-24");
  expect(sent).toEqual([
    { people, on: true },
    { people, id },
  ]);
});

it("생일을 읽지 못하는 앱이나 옛 서버에서는 줄을 보이지 않는다", async () => {
  delete server.birthdays;
  await show();
  expect(text()).toBe("");
  queryClient.clear();
  server.birthdays = null;
  delete phone.birthdays;
  await show();
  expect(text()).toBe("");
  queryClient.clear();
  vi.mocked(requestPersonal).mockRejectedValueOnce(Error("offline"));
  await show();
  expect(text()).toBe("");
  await refresh("2026-12-25", "켬");
  expect(phone.allowed).not.toHaveBeenCalled();
});

it("상태를 읽지 못하면 빈 화면 대신 까닭을 보인다", async () => {
  vi.mocked(requestPersonal).mockRejectedValue(Error("offline"));
  await show();
  expect(text()).toContain("지금 상태를 확인하지 못했어요");
});
