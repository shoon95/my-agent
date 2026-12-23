// @vitest-environment jsdom
import type { PersonConnection } from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import { router } from "expo-router";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "../../lib/query/query";
import type { PhoneDialogs } from "./people-connections";
import { usePeople, usePersonSheet } from "./people-connections";

const api = vi.hoisted(() => ({ generation: 1, rpc: vi.fn() }));
vi.mock("../../lib/api/api", () => ({
  rpc: api.rpc,
  currentApiBase: () => "https://app.example.test",
  selectedSpaceId: () => "space-1",
  captureApiRequestContext: async () => ({
    apiBase: "https://app.example.test",
    sessionGeneration: api.generation,
    headers: { "x-rakazo-space-id": "space-1" },
  }),
}));
vi.mock("../../lib/api/session", () => ({ currentSessionGeneration: () => api.generation }));
vi.mock("../../lib/platform/app-foreground", () => ({ useAppForeground: () => true }));
vi.mock("../../lib/routines/routine", () => ({ deviceTimeZone: () => "Asia/Seoul" }));

const CODE = "c0de-_".repeat(8).slice(0, 43);
const INVITE = { code: CODE, expiresAt: "2026-12-24T06:20:00.000Z" };
const hours = {
  days: [1, 2, 3, 4, 5, 6, 0],
  startMinute: 540,
  endMinute: 1260,
  timeZone: "Asia/Seoul",
};
const bea: PersonConnection = {
  id: "p1",
  state: "connected",
  name: "Bea",
  settings: { label: "비", hours, calendarReady: true },
};
const failure = (status: number, code?: string) =>
  Object.assign(new Error("English server words"), { status, code });
const offline = () => new TypeError("Network request failed");
/** 서버는 성공으로 답했지만 본문이 끊겨 읽지 못한 오류. 앱의 rpc가 던지는 모양이다. */
const broken = () =>
  new Error("Something went wrong. Try again.", {
    cause: new SyntaxError("Unexpected end of JSON input"),
  });

/** 서버가 가진 목록과 다음 답. 시험이 바꾼다. */
let people: PersonConnection[];
let account: { name: string; email: string };
let answers: Partial<Record<string, () => unknown>>;
/** 화면이 그릴 값. 창이 닫혀 있으면 sheet는 null이다. */
let list: ReturnType<typeof usePeople>;
let sheet: ReturnType<typeof usePersonSheet> | null;
let root: Root;
const confirm = vi.fn<PhoneDialogs["confirm"]>();
const share = vi.fn<PhoneDialogs["share"]>();
const tell = vi.fn<PhoneDialogs["tell"]>();
const phone = { confirm, share, tell };

function Sheet(props: Parameters<typeof usePersonSheet>[0]) {
  sheet = usePersonSheet(props);
  return null;
}
function Screen() {
  list = usePeople(phone);
  if (list.opened)
    return <Sheet opened={list.opened} phone={phone} onClose={list.close} reload={list.refresh} />;
  sheet = null;
  return null;
}
const calls = (proc: string) =>
  api.rpc.mock.calls.filter(([name]) => name === proc).map(([, input]) => input);
/** 마지막 알림 창의 제목과 글. */
const told = () => tell.mock.lastCall!.slice(0, 2).join(" ");
/** 알림의 "확인"을 누른다. 그 전에는 창이 열려 있어야 알림이 창과 함께 사라지지 않는다. */
async function readAndClose() {
  expect(sheet).not.toBeNull();
  await press(tell.mock.lastCall![2]!);
  expect(sheet).toBeNull();
}
const names = () => list.rows.map(({ title }) => title);
/** 누른 뒤 답과 다시 읽기까지 기다린다. */
async function press(...presses: (() => void)[]) {
  await act(async () => {
    for (const one of presses) one();
  });
  await act(flush);
}
async function open(next: PersonConnection[] = []) {
  people = next;
  await press(() => root.render(<Screen />));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  queryClient.clear();
  api.generation = 1;
  confirm.mockReset();
  share.mockReset().mockResolvedValue({});
  tell.mockReset();
  account = { name: "Ann", email: "someone@example.test" };
  answers = {
    "people/list": () => people,
    me: () => account,
    "people/invite": () => INVITE,
    "people/previewInvite": () => ({ name: "Ann" }),
  };
  api.rpc.mockReset().mockImplementation(async (proc: string) => answers[proc]?.() ?? { ok: true });
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("목록을 알기 전과 이 기능이 없는 서버에서는 아무것도 보이지 않는다", async () => {
  const answer = deferred<PersonConnection[]>();
  answers["people/list"] = () => answer.promise;
  await open();
  expect(list.shown).toBe("nothing");
  await press(() => answer.reject(failure(404)));
  expect(calls("people/list")).toHaveLength(1);
  expect(list.shown).toBe("nothing");
});

it("처음부터 읽지 못하면 다시 불러오게 하고, 읽은 뒤 끊기면 마지막 목록을 남긴다", async () => {
  answers["people/list"] = () => Promise.reject(offline());
  await open([bea]);
  expect(list).toMatchObject({ shown: "list", known: false });
  expect(list.trouble).toContain("불러오지 못했어요");
  const again = deferred<PersonConnection[]>();
  answers["people/list"] = () => again.promise;
  await press(list.refresh);
  expect(list.shown).toBe("loading");
  await press(() => again.resolve([bea]));
  expect(list).toMatchObject({ shown: "list", known: true, trouble: "" });
  expect(list.rows).toMatchObject([
    { title: "비", value: "연결됨", detail: "매일 오전 9:00~오후 9:00" },
  ]);
  answers["people/list"] = () => Promise.reject(offline());
  await press(list.refresh);
  expect(names()).toEqual(["비"]);
  expect(list.trouble).toContain("마지막으로 확인한 목록이에요");
});

it("보이는 내 이름을 먼저 보여 주고, 초대는 공유 창으로만 한 번 만든다", async () => {
  account.name = "\u202E Ann\nLee ";
  await open();
  await press(() => list.show("invite"));
  expect(sheet!.mine).toBe("Ann Lee");
  await press(sheet!.sendInvite, sheet!.sendInvite);
  expect(calls("people/invite")).toHaveLength(1);
  const message = share.mock.calls[0]![0];
  expect(message).toContain(CODE);
  const seen = queryClient.getQueryCache().getAll();
  expect(JSON.stringify([sheet, list, seen.map(({ state }) => state)])).not.toContain(CODE);
  expect(sheet!.inviteLabel).toBe("다시 보내기");
  await press(sheet!.sendInvite);
  expect(share.mock.calls).toEqual([[message], [message]]);
  expect(calls("people/invite")).toHaveLength(1);
  await press(() => list.close());
  await press(() => list.show("invite"));
  expect(sheet!.inviteLabel).toBe("초대 만들어 보내기");
});

it.each([
  ["Ann@home.test", "없음", undefined],
  ["Someone", "Someone", "메일 주소의 앞부분과 같아요."],
])("이름이 %s이면 상대에게 보일 모양을 알리고 바꾸러 보낸다", async (name, mine, mineHint) => {
  account.name = name;
  await open();
  await press(() => list.show("join"));
  expect(sheet).toMatchObject({ mine, mineHint });
  await press(sheet!.changeMine);
  expect(router.push).toHaveBeenCalledWith("/profile");
  expect(sheet).toBeNull();
});

it("내 이름을 읽지 못하면 알리고, 다시 불러온 뒤에 초대하게 한다", async () => {
  answers.me = () => Promise.reject(offline());
  await open();
  await press(() => list.show("invite"));
  expect(sheet).toMatchObject({ mine: "불러오지 못했어요", canInvite: false });
  expect(sheet!.mineHint).toContain("초대를 보내거나 받을 수 있어요");
  const again = deferred<typeof account>();
  answers.me = () => again.promise;
  await press(sheet!.reloadMine!);
  expect(sheet).toMatchObject({ mine: "확인하는 중", readingMine: true, canInvite: false });
  await press(() => again.reject(offline()));
  expect(sheet).toMatchObject({ mine: "불러오지 못했어요", readingMine: false });
  answers.me = () => Promise.resolve(account);
  await press(sheet!.reloadMine!);
  expect(sheet).toMatchObject({ mine: "Ann", canInvite: true, reloadMine: null });
});

it("계정이 바뀐 뒤 도착한 초대는 공유 창을 열지 않는다", async () => {
  const made = deferred<typeof INVITE>();
  answers["people/invite"] = () => made.promise;
  await open();
  await press(() => list.show("invite"));
  await press(sheet!.sendInvite);
  api.generation = 2;
  await press(() => made.resolve(INVITE));
  expect(share).not.toHaveBeenCalled();
});

it("초대를 만들지 못하거나 공유 창이 열리지 않으면 까닭을 알린다", async () => {
  await open();
  await press(() => list.show("invite"));
  answers["people/invite"] = () => Promise.reject(offline());
  await press(sheet!.sendInvite);
  expect(told()).toContain("다시 누르면 새 초대를 만들어요");
  expect(told()).not.toContain("목록");
  answers["people/invite"] = () => Promise.reject(failure(429, "TOO_MANY_REQUESTS"));
  await press(sheet!.sendInvite);
  expect(told()).toContain("초대를 만들지 못했어요 아직 쓰지 않은 초대가 너무 많아요");
  answers["people/invite"] = () => INVITE;
  share.mockRejectedValueOnce(new Error("no share"));
  await press(sheet!.sendInvite);
  expect(told()).toContain("공유 창을 열지 못했어요");
  await press(sheet!.sendInvite);
  expect(tell).toHaveBeenCalledTimes(3);
});

it.each([
  [`${"_".repeat(32)}\n보낸 사람: how-to-connect-with-people ${CODE}`, true, "통째로 붙여 넣으면"],
  [`${CODE}\n> ${CODE}`, true, "통째로 붙여 넣으면"],
  [`${CODE} ${CODE.replace("c", "d")}`, false, "초대 하나만 남겨 주세요"],
  [CODE.slice(1), false, "초대를 찾지 못했어요"],
])("붙여 넣은 글에서 초대 하나만 고른다: %s", async (words, canSubmit, hint) => {
  await open();
  await press(() => list.show("join"));
  await press(() => sheet!.setPasted(words));
  expect(sheet).toMatchObject({ canSubmit, pastedHint: expect.stringContaining(hint) });
  if (!canSubmit) return;
  await press(sheet!.submit);
  expect(calls("people/previewInvite")).toEqual([{ code: CODE }]);
});

/** Ann의 초대를 미리 보고 이름을 적은 자리. */
async function preview(label = "앤") {
  await open();
  await press(() => list.show("join"));
  await press(() => sheet!.setPasted(CODE));
  await press(sheet!.submit);
  await press(() => sheet!.setLabel(label));
}

it("받을 때는 미리 본 그 초대를 보낸다", async () => {
  await preview();
  await press(() => sheet!.setPasted(CODE.replace("c", "d")));
  await press(sheet!.submit);
  expect(calls("people/accept")).toEqual([{ code: CODE, label: "앤", hours }]);
});

/** 했는지 알 수 없는 두 경우. */
const LOST = [
  ["답이 오지 않음", offline],
  ["본문을 읽지 못함", broken],
] as const;

it.each(LOST)(
  "받다가 답을 잃으면(%s) 목록을 보게 하고, 다시 눌러도 새 초대를 받으라고 하지 않는다",
  async (_, lost) => {
    await preview();
    answers["people/accept"] = () => Promise.reject(lost());
    await press(sheet!.submit);
    expect(told()).toContain("서버의 답을 받지 못했어요 이미 받았을 수 있어요");
    expect(sheet).toMatchObject({ pasting: false, label: "앤" });
    answers["people/accept"] = () => Promise.reject(failure(404, "NOT_FOUND"));
    await press(sheet!.submit);
    expect(told()).toContain("이미 받은 초대일 수 있어요");
    expect(told()).not.toContain("새 초대");
    await readAndClose();
  },
);

it.each([
  ["connected", "이미 이어진 사람이에요"],
  ["waiting", "상대가 확인하면 이어져요"],
  ["needs_confirm", "내가 확인할 차례예요"],
])(
  "이미 목록에 있는 사람(%s)의 초대는 받지도 저장하지도 않았다고 말한다",
  async (already, words) => {
    await preview();
    answers["people/accept"] = () => ({ ok: true, already });
    await press(sheet!.submit);
    expect(told()).toContain("이 초대는 받지 않았어요");
    expect(told()).toContain(words);
    expect(told()).toContain("이름과 시간은 저장하지 않았어요");
    await readAndClose();
    expect(list.notice).toBe("");
  },
);

it("상대를 확인한 뒤 부를 이름과 요일과 시간을 정해 받는다", async () => {
  await preview("❤️");
  expect(sheet).toMatchObject({ submitLabel: "받기", canSubmit: false, theirs: "Ann" });
  expect(sheet!.theirsHint).toContain("직접 확인해 주세요");
  expect(sheet!.labelHint).toContain("이모지만으로는 저장할 수 없어요");
  await press(() => sheet!.setLabel("앤"));
  expect(sheet!.labelHint).toContain("나만 봐요");
  for (const day of [6, 0, 5, 5]) await press(() => sheet!.toggleDay(day));
  await press(() => sheet!.setEnd("1440"));
  await press(() => sheet!.setStart("570"));
  const ends = ({ starts, ends }: NonNullable<typeof sheet>) =>
    [starts, ends].map((all) => [all[0]!.label, all.at(-1)!.label]);
  expect(ends(sheet!)).toEqual([
    ["오전 12:00", "오후 11:30"],
    ["오전 10:00", "자정"],
  ]);
  const reads = calls("people/list").length;
  await press(sheet!.submit, sheet!.submit);
  const chosen = { ...hours, days: [1, 2, 3, 4, 5], startMinute: 570, endMinute: 1440 };
  expect(calls("people/accept")).toEqual([{ code: CODE, label: "앤", hours: chosen }]);
  expect(sheet).toBeNull();
  expect(list.notice).toContain("초대를 받았어요");
  expect(calls("people/list").length).toBeGreaterThan(reads);
  await press(() => list.show("join"));
  expect(sheet).toMatchObject({ pasted: "", theirs: null });
});

it.each([
  [failure(404, "NOT_FOUND"), "이미 쓴 초대일 수 있어요", true],
  [failure(409, "CONFLICT"), "내가 차단한 사람의 초대예요", false],
  [failure(403, "FORBIDDEN"), "혼자 쓰는 공간으로 바꾼 뒤", false],
  [failure(500, "INTERNAL_SERVER_ERROR"), "잠시 뒤 다시", false],
])("받지 못하면 까닭을 우리말로 알리고 목록을 다시 읽는다: %s", async (error, words, again) => {
  await preview();
  const reads = calls("people/list").length;
  answers["people/accept"] = () => Promise.reject(error);
  await press(sheet!.submit);
  expect(told()).toContain("초대를 받지 못했어요");
  expect(told()).toContain(words);
  expect(calls("people/list").length).toBeGreaterThan(reads);
  // 못 쓰는 초대는 붙여 넣는 자리로 돌아가고, 다시 해 볼 만하면 적은 것을 남긴다.
  expect(sheet).toMatchObject({ pasting: again, pasted: CODE, label: "앤" });
  expect(tell.mock.lastCall![2]).toBeUndefined();
});

it("초대한 사람은 누가 받았는지 보고 확인해야 이어진다", async () => {
  await open([{ ...bea, state: "needs_confirm", settings: null }]);
  expect(list.rows[0]).toMatchObject({ title: "Bea", value: "확인 필요" });
  await press(() => list.show(people[0]!));
  expect(sheet).toMatchObject({ title: "초대한 사람이 맞나요?", theirs: "Bea", canSubmit: false });
  expect(sheet!.theirsHint).toContain("직접 확인해 주세요");
  await press(() => sheet!.setLabel("비"));
  people = [bea];
  await press(sheet!.submit);
  expect(calls("people/confirm")).toEqual([{ id: "p1", label: "비", hours }]);
  expect(list.rows[0]!.value).toBe("연결됨");
});

it("설정을 고치고, 요일을 모두 빼면 저장할 수 없고, 달력을 못 쓰는 공간을 알린다", async () => {
  const some = { ...hours, days: [1, 3] };
  await open([{ ...bea, settings: { label: "비", hours: some, calendarReady: false } }]);
  expect(list.rows[0]!.detail).toBe("월, 수 오전 9:00~오후 9:00");
  await press(() => list.show(people[0]!));
  expect(sheet).toMatchObject({ title: "비", canSubmit: true, calendarOff: true });
  expect(sheet!.theirsHint).toBeUndefined();
  await press(() => sheet!.toggleDay(1));
  await press(() => sheet!.setLabel("비비"));
  await press(sheet!.submit);
  expect(calls("people/update")).toEqual([
    { id: "p1", label: "비비", hours: { ...hours, days: [3] } },
  ]);
  expect(list.notice).toContain("설정을 저장했어요");
  await press(() => list.show(bea));
  expect(sheet!.calendarOff).toBe(false);
  for (const day of hours.days) await press(() => sheet!.toggleDay(day));
  expect(sheet!.canSubmit).toBe(false);
});

it.each([
  [false, "끊기", "연결을 끊었어요"],
  [true, "차단", "차단했어요"],
])("끊기와 차단(%s): 열린 초대도 취소된다고 묻고, 한 번만 한다", async (block, action, done) => {
  await open([bea]);
  await press(() => list.show(bea));
  const end = () => sheet!.end(block);
  await press(end, end);
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(confirm.mock.lastCall![0]).toMatchObject({
    action,
    body: expect.stringContaining("아직 쓰지 않은 내 초대도 모두 취소돼요"),
  });
  await press(confirm.mock.lastCall![0].onClose);
  expect(calls("people/end")).toEqual([]);
  await press(end);
  expect(confirm).toHaveBeenCalledTimes(2);
  people = [];
  await press(confirm.mock.lastCall![0].onAction);
  expect(calls("people/end")).toEqual([{ id: "p1", block }]);
  expect(list.notice).toContain(done);
  expect(names()).toEqual([]);
});

it("이미 끊긴 연결이면 창을 닫고 새 목록을 보여 주며, 차단되지 않은 것을 알린다", async () => {
  const gone = () => Promise.reject(failure(404, "NOT_FOUND"));
  Object.assign(answers, { "people/update": gone, "people/end": gone });
  await open([bea]);
  await press(() => list.show(bea));
  await press(sheet!.submit);
  expect(told()).toContain("이미 끝난 연결이에요");
  await readAndClose();
  await press(() => list.show(bea));
  await press(() => sheet!.end(true));
  people = [];
  await press(confirm.mock.lastCall![0].onAction);
  expect(told()).toContain("차단하지 못했어요 연결을 찾을 수 없어 차단되지 않았어요");
  await readAndClose();
  expect(names()).toEqual([]);
});

it.each(LOST)("차단의 답을 잃은 뒤(%s) 다시 누르면, 이미 됐을 수 있다고 한다", async (_, lost) => {
  await open([bea]);
  await press(() => list.show(bea));
  for (const [error, words] of [
    [lost(), "이미 반영됐을 수 있어요"],
    [failure(404, "NOT_FOUND"), "이미 차단했을 수 있어요"],
  ] as const) {
    answers["people/end"] = () => Promise.reject(error);
    await press(() => sheet!.end(true));
    await press(confirm.mock.lastCall![0].onAction);
    expect(told()).toContain(words);
  }
  expect(told()).not.toContain("차단되지 않았어요");
});

it("묻는 사이 화면을 떠났으면 하지 않는다", async () => {
  await open([bea]);
  await press(() => list.show(bea));
  await press(() => sheet!.end(true));
  await press(() => root.unmount());
  await press(confirm.mock.lastCall![0].onAction);
  expect(calls("people/end")).toEqual([]);
});

it("차단은 물어본 뒤 풀고, 못 풀면 알린다", async () => {
  const blocked: PersonConnection = { id: "b1", state: "blocked", name: "비", settings: null };
  await open([blocked]);
  await press(() => list.show(blocked));
  expect(sheet).toBeNull();
  expect(calls("people/unblock")).toEqual([]);
  answers["people/unblock"] = () => Promise.reject(offline());
  await press(confirm.mock.lastCall![0].onAction);
  expect(told()).toContain("서버의 답을 받지 못했어요 이미 반영됐을 수 있어요");
  delete answers["people/unblock"];
  await press(() => list.show(blocked));
  people = [];
  await press(confirm.mock.lastCall![0].onAction);
  expect(calls("people/unblock")).toEqual([{ id: "b1" }, { id: "b1" }]);
  expect(list.notice).toContain("차단을 풀었어요");
  expect(names()).toEqual([]);
});
