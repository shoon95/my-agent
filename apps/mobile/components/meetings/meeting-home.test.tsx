// @vitest-environment jsdom
import { deferred } from "@rakazo/core/test-async";
import { deleteItemAsync } from "expo-secure-store";
import type { ReactNode } from "react";
import { act, createElement, useState } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { joinChoices } from "../../lib/meetings/join-choices";
import type { Room } from "../../lib/meetings/meeting-rooms";
import { MeetingHome } from "./meeting-home";

type Row = {
  title: string;
  detail?: string;
  value?: string;
  disabled?: boolean;
  onPress?: () => void;
};
type Toggle = { label: string; value: boolean; onChange: (value: boolean) => void };
type Input = { value: string; onChangeText: (value: string) => void };
vi.mock("../native/native-action-button", () => ({
  NativeActionButton: ({ label, ...row }: Omit<Row, "title"> & { label: string }) =>
    createElement(
      "button",
      { type: "button", disabled: row.disabled, onClick: row.onPress },
      label,
    ),
}));
vi.mock("../ui/empty-state", () => ({
  EmptyState: ({ message }: { message: string }) => createElement("p", {}, message),
}));
vi.mock("../settings/settings-group", () => ({
  SettingsFooter: ({ children }: { children: string }) => createElement("p", {}, children),
  SettingsGroup: ({ footer, children }: { footer?: string; children: ReactNode }) =>
    createElement("section", {}, children, footer),
  SettingsRow: ({ title, detail, value, disabled, onPress }: Row) =>
    createElement(
      "div",
      {},
      createElement("button", { type: "button", disabled, onClick: onPress }, title),
      detail,
      value,
    ),
  SettingsSwitch: ({ label, value, onChange }: Toggle) =>
    createElement(
      "button",
      { type: "button", "aria-checked": value, onClick: () => onChange(!value) },
      label,
    ),
  SettingsInputRow: ({ value, onChangeText }: Input) =>
    createElement("input", { value, onInput: (e) => onChangeText(e.currentTarget.value) }),
}));

const LINK = "https://meet.google.com/abc-defg-hij";
const meeting = (status: string, id = status): Room => ({
  id,
  title: `회의 ${id}`,
  status,
  created: new Date(2026, 11, 27, 15).getTime(),
  capturing: false,
  paired: 0,
  publicReplies: 0,
  publicOffers: 0,
  hostMode: 0,
  retryable: false,
  hasOffer: 0,
});
const onJoin = vi.fn();
const onLeave = vi.fn();
const onOpen = vi.fn();
let root: Root;

function Screen({ rooms }: { rooms: Room[] }) {
  const [url, onUrl] = useState("");
  const props = { rooms, pendingRooms: [], ready: true, busy: false, url, onUrl };
  return createElement(MeetingHome, { ...props, onJoin, onLeave, onOpen });
}
async function show(...rooms: Room[]) {
  await act(async () => root.render(createElement(Screen, { rooms })));
}
const text = () => document.body.textContent ?? "";
const button = (name: string) =>
  [...document.querySelectorAll("button")].find((x) => x.textContent === name);
async function press(name: string) {
  expect(button(name), name).toBeDefined();
  await act(async () => button(name)?.click());
}
async function type(value: string) {
  const input = document.querySelector("input");
  if (!input) throw new Error("링크 칸이 없다");
  // React는 value를 직접 바꾸면 알아채지 못한다.
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  await act(async () => input.dispatchEvent(new Event("input", { bubbles: true })));
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const spy of [onJoin, onLeave, onOpen]) spy.mockReset();
  await joinChoices.set({
    proactive: true,
    publicOffers: false,
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

it("링크를 넣고 참가만 누르면 남에게 보이는 것은 끈 채 들어간다", async () => {
  await show();
  expect(text()).toContain("참가자 동의를 받았다고 확인");
  expect(button("참가")?.disabled).toBe(true);
  expect(button("내가 주최하는 회의")).toBeUndefined();
  await type(` ${LINK} `);
  await press("참가");
  expect(onJoin).toHaveBeenCalledExactlyOnceWith({
    action: "join",
    url: LINK,
    approved: true,
    proactive: true,
    publicOffers: false,
    hostMode: false,
    publicReplies: false,
  });
});

it("링크를 고쳐도 고른 참가 방식을 그대로 보내고 폰에 기억한다", async () => {
  await show();
  await type(LINK);
  await press("참가 방식");
  await press("전체 채팅에 먼저 제안");
  await press("내가 주최하는 회의");
  await press("전체 채팅으로 답장");
  await type(`${LINK}?a`);
  expect(text()).toContain("내가 주최, 모두에게 답장, 모두에게 제안");
  await press("참가");
  const chosen = { proactive: true, publicOffers: true, hostMode: true, publicReplies: true };
  expect(onJoin).toHaveBeenCalledWith(expect.objectContaining(chosen));

  vi.resetModules();
  const restarted = await import("../../lib/meetings/join-choices");
  // 내가 주최하는지는 회의마다 다르므로 남기지 않는다.
  expect(await restarted.joinChoices.load()).toEqual({ proactive: true, publicOffers: true });
});

it("다른 회의로 바꾸거나 참가하고 나면 앞 회의의 주최자 선택을 끈다", async () => {
  await show();
  for (const next of ["https://meet.google.com/zzz-defg-hij", ""]) {
    await type(LINK);
    if (!button("내가 주최하는 회의")) await press("참가 방식");
    await press("내가 주최하는 회의");
    await press("전체 채팅으로 답장");
    expect(text()).toContain("내가 주최, 모두에게 답장");
    await type(next);
    expect(text()).not.toContain("내가 주최, ");
  }
});

it("폰에 저장한 선택을 읽기 전에는 참가하거나 참가 방식을 바꿀 수 없다", async () => {
  const off = { proactive: false, publicOffers: false };
  const reading = deferred<typeof off>();
  const load = vi.spyOn(joinChoices, "load").mockReturnValueOnce(reading.promise);
  await show();
  await type(LINK);
  expect(button("참가")?.disabled).toBe(true);
  expect(button("참가 방식")?.disabled).toBe(true);
  await act(async () => {
    await joinChoices.set(off);
    reading.resolve(off);
  });
  expect(button("참가")?.disabled).toBe(false);
  expect(text()).toContain("제안 안 함");
  load.mockRestore();
});

it("위 선택을 끄면 딸린 공개 선택은 보내지 않는다", async () => {
  await joinChoices.set({
    proactive: false,
    publicOffers: true,
  });
  await show();
  await type(LINK);
  expect(text()).toContain("제안 안 함");
  await press("참가");
  const sent = { proactive: false, publicOffers: false, hostMode: false, publicReplies: false };
  expect(onJoin).toHaveBeenCalledWith(expect.objectContaining(sent));
});

it("처음 쓰는 폰은 나만 보는 제안만 켜고, 모두 끈 것도 기억한다", async () => {
  const off = { proactive: false, publicOffers: false };
  await joinChoices.set(off);
  vi.resetModules();
  const saved = await import("../../lib/meetings/join-choices");
  expect(await saved.joinChoices.load()).toEqual(off);

  await deleteItemAsync("rakazo.meetingJoinChoices");
  vi.resetModules();
  const fresh = await import("../../lib/meetings/join-choices");
  expect(await fresh.joinChoices.load()).toEqual({ ...off, proactive: true });
});

it.each([
  ["waiting", "입장 기다리는 중"],
  ["joined", "참가 중"],
])("%s 회의가 있으면 링크 칸 대신 카드와 나가기를 맨 위에 둔다", async (status, label) => {
  const live = meeting(status);
  await show(meeting("ready"), live);
  expect(document.querySelector("input")).toBeNull();
  expect(button("참가")).toBeUndefined();
  const card = document.querySelector("section")?.textContent;
  expect(card).toContain(`회의 ${status}`);
  expect(card).toContain(label);
  await press("나가기");
  expect(onLeave).toHaveBeenCalledExactlyOnceWith(live);
});

it("정리 중인 회의는 카드만 보이고 나가기는 없다", async () => {
  await show(meeting("leaving"));
  expect(text()).toContain("녹화 정리 중");
  expect(button("나가기")).toBeUndefined();
  expect(document.querySelector("input")).toBeNull();
});

it("기록은 날짜와 상태를 보이고, 없으면 다음에 할 일을 말한다", async () => {
  await show(meeting("ready"));
  expect(text()).toContain("2026년 12월 27일 오후 3:00회의록 완성");
  expect(text()).not.toContain("링크를 보내도");
  await press("회의 ready");
  expect(onOpen).toHaveBeenCalledWith("ready");
  await show();
  expect(text()).toContain("내 비서와의 대화에 Google Meet 링크를 보내도 바로 들어가요.");
});

it("분석 연결 안내가 있어도 회의에 참가할 수 없는 이유를 함께 보여 준다", async () => {
  const notice = "Mac에서 분석 중이에요.";
  const props = { rooms: [], pendingRooms: [], ready: false, notice, busy: false, url: "" };
  await act(async () =>
    root.render(createElement(MeetingHome, { ...props, onUrl: vi.fn(), onJoin, onLeave, onOpen })),
  );
  expect(text()).toContain("회의 참가 서비스가 준비 중이에요.");
  expect(text()).toContain(notice);
});
