// @vitest-environment jsdom

import type { ReactNode } from "react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { RecurringPayments } from "./RecurringPayments";

type Button = { label?: string; title?: string; accessibilityLabel?: string; onPress?: () => void };
const button = ({ label, title, accessibilityLabel, onPress }: Button) =>
  createElement(
    "button",
    { type: "button", onClick: onPress },
    accessibilityLabel ?? title ?? label,
  );
vi.mock("../native/native-action-button", () => ({
  NativeActionButton: (props: Button) => button(props),
}));
vi.mock("../native/form-modal-sheet", () => ({
  FormModalSheet: ({ children }: { children: ReactNode }) => createElement("dialog", {}, children),
}));
vi.mock("../settings/settings-group", () => ({
  SettingsGroup: ({ label, children }: { label?: string; children: ReactNode }) =>
    createElement("section", {}, label, children),
  SettingsRow: ({ detail, trailing, ...row }: Button & { detail: string; trailing?: ReactNode }) =>
    createElement("div", {}, button(row), detail, trailing),
}));

const row = (id: number, name: string) => ({
  id,
  name,
  detail: "매달 9,900원",
  basis: "12월 5일 메일",
});
const none = { total: "", regular: [], maybe: [], hidden: [] };
const save = vi.fn();
const root = createRoot(document.body.appendChild(document.createElement("div")));
async function show(payments: object) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const props = { payments: { ...none, ...payments }, busy: false, save };
  await act(async () => root.render(createElement(RecurringPayments, props)));
  return document.body.textContent;
}
async function press(name: string) {
  const found = [...document.querySelectorAll("button")].find((x) => x.textContent === name);
  await act(async () => found?.click());
}
afterEach(() => vi.unstubAllGlobals());

it("정기 결제가 있을 때만 한 줄을 보이고, 누르면 목록에서 숨기고 되살린다", async () => {
  expect(await show({})).toBe("");
  const regular = [row(1, "넷플릭스"), row(2, "멜론")];
  const line = await show({ total: "19,800원", regular, hidden: [row(3, "왓챠")] });
  expect(line).toBe("정기 결제2개, 이번 달 예상 19,800원");
  await press("정기 결제");
  expect(document.querySelector("dialog")?.textContent).toContain("매달 9,900원\n12월 5일 메일");
  await press("멜론 숨기기");
  expect(save).toHaveBeenLastCalledWith({ action: "hidePayment", id: 2, hidden: true });
  await press("왓챠 되살리기");
  expect(save).toHaveBeenLastCalledWith({ action: "hidePayment", id: 3, hidden: false });
  // 확실한 것이 없어도 숨긴 것은 되살릴 수 있어야 한다.
  expect(await show({ hidden: [row(3, "왓챠")] })).toMatch(/^숨긴 정기 결제1개/);
  expect(await show({ maybe: [row(4, "티빙")] })).toMatch(/^정기 결제일 수 있어요1개/);
});
