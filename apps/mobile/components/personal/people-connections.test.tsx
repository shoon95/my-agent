// @vitest-environment jsdom
import type { PersonConnection, PersonMatch } from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import { router } from "expo-router";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "../../lib/query/query";
import type { PhoneDialogs } from "./people-connections";
import { refreshPeople, usePeople, usePersonSheet } from "./people-connections";
import { useMatches, useMatchRequest, useMatchSheet, useTodayMatches } from "./person-matches";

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
    body: expect.stringContaining(
      "아직 쓰지 않은 내 초대도 모두 취소돼요. 잡은 약속은 각자 달력에 남아요.",
    ),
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

/** 여기부터는 이어진 사람과 약속 잡기(`person-matches.ts`). 이 컴퓨터의 시간대로 12월의 어느 날 몇 시. */
const time = (day: number, hour: number, minute = 0) =>
  new Date(2026, 11, day, hour, minute).toISOString();
const [FIRST, SECOND, THIRD] = [time(24, 14, 30), time(26, 9), time(27, 0, 5)];
const asked: PersonMatch = {
  id: "m1",
  connectionId: "p1",
  mine: false,
  fromDay: "2026-12-24",
  days: 7,
  minutes: 60,
  expiresAt: time(25, 21),
  state: "waiting",
  times: [],
};
const offered: PersonMatch = { ...asked, mine: true, state: "offered", times: [SECOND, FIRST] };
const refuse = (status: number, code?: string) => () => Promise.reject(failure(status, code));
const cut = () => Promise.reject(offline());

let shared: PersonMatch[];
let matches: ReturnType<typeof useMatches>;
let match: ReturnType<typeof useMatchSheet> | null;
let request: ReturnType<typeof useMatchRequest>;
const [closed, reload] = [vi.fn(), vi.fn()];
const yes = () => confirm.mock.lastCall![0].onAction;

function MatchSheet(props: Parameters<typeof useMatchSheet>[0]) {
  match = useMatchSheet(props);
  return null;
}
function Matches() {
  matches = useMatches(people);
  if (matches.sheet) return <MatchSheet {...matches.sheet} phone={phone} onClose={matches.close} />;
  match = null;
  return null;
}
function Request({ person = bea }) {
  request = useMatchRequest({ person, unsaved: false, phone, onClose: closed, reload });
  return null;
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-23T12:00:00Z") });
  closed.mockReset();
  reload.mockReset();
  people = [bea];
  answers["people/matches"] = () => shared;
  answers["people/matchTimes"] = () => ({ round: 1, times: [SECOND, FIRST] });
});
afterEach(() => void vi.useRealTimers());
/** 목록을 그리고 첫 부탁을 연다. */
async function openMatch(...next: PersonMatch[]) {
  shared = next;
  await press(() => root.render(<Matches />));
  const first = matches.rows[0];
  if (first) await press(() => matches.open(first.match, first.name));
}
/** 그 시각의 줄을 누른다. */
const tap = (time: string) => press(match!.times.find(({ key }) => key === time)!.onPress!);
async function startRequest(person = bea, ...next: PersonMatch[]) {
  shared = next;
  await press(() => root.render(<Request person={person} />));
}

it("내 차례를 위에 두고, 서버가 받는 때까지만 말하고, 누구의 것인지 모르면 보이지 않는다", async () => {
  const rest = [
    { ...asked, id: "a", mine: true, expiresAt: time(26, 0) },
    { ...asked, id: "b", state: "offered", times: [FIRST] },
    { ...asked, id: "c", state: "booked", times: [FIRST], minutes: 90 },
    { ...asked, id: "d", state: "closed" },
    { ...asked, id: "e", mine: true, connectionId: "gone", state: "closed" },
  ] as PersonMatch[];
  await openMatch(...rest, offered, { ...asked, id: "f" });
  const rows = matches.rows.map(({ title, value, detail }) => [title, value, detail]);
  expect(rows).toEqual([
    ["비 님과 약속 잡기", "내 차례", "시각을 하나 눌러 주세요\n12월 25일(금) 21:00 전까지"],
    ["비 님과 약속 잡기", "내 차례", "되는 시각을 골라 주세요\n12월 25일(금) 21:00 전까지"],
    ["비 님과 약속 잡기", "기다림", "답을 기다리고 있어요\n12월 25일(금) 23:59까지"],
    ["비 님과 약속 잡기", "기다림", "상대가 고를 차례예요\n12월 24일(목) 14:30 전까지"],
    ["비 님과 약속 잡기", "잡음", "두 달력에 넣었어요\n12월 24일(목) 14:30~16:00"],
    ["비 님과 약속 잡기", "끝남", "시각을 잡지 못했어요"],
  ]);
  expect(matches.hint).toMatch(/^연결된 사람을 누르면/);
});

it.each([asked, offered])(
  "방금 이어진 사람의 부탁은 이름을 몰라도 있다고 알린다: $state",
  async (next) => {
    const fresh = { ...next, connectionId: "new" };
    await openMatch(fresh);
    expect(matches.rows).toEqual([]);
    expect(matches.hint).toContain("누구의 것인지 아직 모르는 약속 부탁이 있어요");
    people = [bea, { ...bea, id: "new" }];
    await openMatch(fresh);
    expect(matches.hint).not.toContain("누구의 것인지");
    expect(matches.rows).toMatchObject([{ value: "내 차례" }]);
  },
);

it("오늘 화면에는 내 차례만 보이고, 그때만 사람을 읽고, 답한 뒤에도 창이 남는다", async () => {
  let today = {} as ReturnType<typeof useTodayMatches>;
  function Shown({ all }: { all: PersonConnection[] }) {
    matches = useMatches(all, true);
    if (matches.sheet)
      return <MatchSheet {...matches.sheet} phone={phone} onClose={matches.close} />;
    match = null;
    return null;
  }
  function Today() {
    today = useTodayMatches();
    return today.people ? <Shown all={today.people} /> : null;
  }
  shared = [{ ...asked, mine: true }];
  answers["people/list"] = cut;
  answers["people/matches"] = refuse(404);
  await press(() => root.render(<Today />));
  expect(today.trouble).toBe("");
  answers["people/matches"] = refuse(500);
  await press(refreshPeople);
  expect(today.trouble).toContain("새로 온 약속 부탁이 있는지 확인하지 못했어요");
  answers["people/matches"] = () => shared;
  await press(refreshPeople);
  expect([calls("people/list"), today.trouble]).toEqual([[], ""]);
  shared = [asked, { ...asked, id: "m2", mine: true }];
  // 부탁을 읽은 뒤에야 사람을 읽으므로 한 번 더 기다린다.
  await press(refreshPeople);
  await act(flush);
  expect(calls("people/list")).toHaveLength(1);
  expect(today.trouble).toContain("누구의 것인지 불러오지 못했어요");
  answers["people/list"] = () => people;
  await press(refreshPeople);
  expect(today.trouble).toBe("");
  expect(matches).toMatchObject({ hint: "", rows: [{ value: "내 차례", name: "비" }] });
  await press(() => matches.open(matches.rows[0]!.match, "비"));
  await tap(FIRST);
  shared = [{ ...asked, state: "offered", times: [FIRST] }];
  await press(match!.offer);
  expect(matches.rows).toEqual([]);
  expect(match).toMatchObject({ title: "상대가 고를 차례예요", sent: true });
  // 한 번 읽은 뒤에 실패해도 알린다.
  answers["people/matches"] = cut;
  await press(refreshPeople);
  expect(today.trouble).toContain("확인하지 못했어요");
  answers["people/matches"] = () => shared;
  shared = [{ ...asked, connectionId: "new" }];
  await press(refreshPeople);
  expect(matches.hint).toContain("누구의 것인지 아직 모르는 약속 부탁이 있어요");
});

it("연결을 끊으면 그 사람과 주고받은 부탁도 목록에서 사라진다", async () => {
  shared = [offered];
  await press(() =>
    root.render(
      <>
        <Matches />
        <Screen />
      </>,
    ),
  );
  await press(() => list.show(bea));
  await press(() => sheet!.end(false));
  shared = [];
  await press(yes());
  expect(matches.rows).toEqual([]);
  shared = [offered];
  await press(list.refresh);
  expect(matches.rows).toHaveLength(1);
});

it("사람 목록을 처음부터 못 읽으면 되풀이해 부르지 않고 다시 불러오게 한다", async () => {
  let reads = 0;
  // 40번을 넘으면 답하지 않아 시험이 멈추지 않게 한다.
  answers["people/list"] = () => (++reads > 40 ? new Promise(() => {}) : cut());
  shared = [offered];
  // 화면보다 느슨하게, 목록이 없어도 보일 때면 약속을 그린다.
  function Tab() {
    list = usePeople(phone);
    return list.shown === "list" ? <Matches /> : null;
  }
  await press(() => root.render(<Tab />));
  await press(list.refresh);
  await new Promise((done) => setTimeout(done, 100));
  expect(reads).toBe(2);
  expect(list).toMatchObject({ shown: "list", known: false, fetching: false });
  expect(list.trouble).toBe("다른 사람과의 연결을 불러오지 못했어요.");
});

it("고친 설정을 저장하지 않았으면 그대로 부탁하지 못하게 한다", async () => {
  const Both = () => {
    sheet = usePersonSheet({ opened: bea, phone, onClose: closed, reload });
    const { person, unsaved } = sheet;
    request = useMatchRequest({ person, unsaved, phone, onClose: closed, reload });
    return null;
  };
  shared = [];
  await press(() => root.render(<Both />));
  for (const change of [() => sheet!.toggleDay(1), () => sheet!.setEnd("600")]) {
    expect(request.blocked).toBe("");
    await press(change);
    expect(request.blocked).toContain("먼저 저장해 주세요");
    await press(() => sheet!.setEnd("1260"));
    if (!sheet!.hours.days.includes(1)) await press(() => sheet!.toggleDay(1));
  }
  await press(() => sheet!.setLabel("비비"));
  expect(request.blocked).toContain("먼저 저장해 주세요");
});

it.each([
  ["옛 서버", refuse(404), /^$/],
  ["끊긴 인터넷", cut, /약속 부탁을 불러오지 못했어요/],
])("%s에서는 약속을 잡을 수 있다고 하지 않는다", async (_, answer, hint) => {
  answers["people/matches"] = answer;
  await openMatch();
  expect(matches.rows).toEqual([]);
  expect(matches.hint).toMatch(hint);
  await startRequest();
  expect(request.canAsk).toBe(false);
});

it("보낸 사람에게 거절이나 상대의 사정을 짐작하게 하는 말을 하지 않는다", async () => {
  await openMatch({ ...asked, mine: true });
  expect(match).toMatchObject({ times: [], consent: "", limits: "" });
  expect(match!.text).toContain("답이 없으면 끝나요");
  await press(match!.end);
  expect(confirm.mock.lastCall![0].title).toBe("부탁을 취소할까요?");
  expect(calls("people/endMatch")).toEqual([]);
  confirm.mock.lastCall![0].onClose();
  confirm.mockClear();
  shared = [{ ...asked, mine: true, state: "closed" }];
  await press(() => void queryClient.invalidateQueries());
  expect(match).toMatchObject({ title: "시각을 잡지 못했어요", text: "", times: [] });
  expect(match!.leave!.hint).toContain("하루에 2번까지");
  await press(match!.end);
  expect(confirm).not.toHaveBeenCalled();
  expect(calls("people/endMatch")).toEqual([{ id: "m1" }]);
  expect(matches).toMatchObject({ sheet: null, notice: "치웠어요." });
  await press(refreshPeople);
  await openMatch({ ...asked, state: "closed" });
  expect(matches.notice).toBe("");
  expect(match).toMatchObject({ times: [], choosing: false, canMore: false });
  expect(calls("people/matchTimes")).toEqual([]);
});

it("받은 사람은 후보를 한 번 더 찾고, 고른 시각만 한 번 보낸다", async () => {
  await openMatch(asked);
  expect(match!.times.map(({ title }) => title)).toEqual([
    "12월 24일(목) 14:30~15:30",
    "12월 26일(토) 09:00~10:00",
  ]);
  expect(match).toMatchObject({ canMore: true, canOffer: false });
  expect(match!.consent).toContain("하나를 누르면 내 달력에 바로 들어가요. 다시 묻지 않아요");
  expect(match!.limits).toContain("구글 같은 다른 달력에는 넣지 않고");
  answers["people/matchTimes"] = () => ({ round: 2, times: [SECOND, FIRST, THIRD] });
  await press(match!.more, match!.more);
  expect(calls("people/matchTimes").filter((input) => input.round === 2)).toHaveLength(1);
  expect(match).toMatchObject({ canMore: false, all: true });
  for (const one of [THIRD, FIRST, SECOND, SECOND]) await tap(one);
  expect(match!.times.map(({ checked }) => checked)).toEqual([true, false, true]);
  expect(match!.offerLabel).toBe("고른 시각 2개 보내기");
  shared = [{ ...asked, state: "offered", times: [FIRST, THIRD] }];
  await press(match!.offer, match!.offer);
  expect(calls("people/offerMatch")).toEqual([{ id: "m1", times: [FIRST, THIRD] }]);
  expect(match).toMatchObject({ title: "상대가 고를 차례예요", sent: true, canOffer: false });
  await press(match!.end);
  expect(confirm.mock.lastCall![0].body).toContain("상대에게 시각을 잡지 못했다고 바로 보여요");
  await tap(SECOND);
  expect(match).toMatchObject({ sent: false, offerLabel: "고른 시각 3개 보내기" });
});

it("보내거나 거절한 뒤 목록을 다시 못 읽어도, 창과 목록이 한 것과 같다", async () => {
  await openMatch(asked);
  await tap(FIRST);
  answers["people/matches"] = cut;
  await press(match!.offer);
  expect(match).toMatchObject({ title: "상대가 고를 차례예요", sent: true, canOffer: false });
  // "거절"로 남으면 상대에게 알리지 않는다는 틀린 말을 한다.
  expect(match!.leave!.label).toBe("거두기");
  expect(matches.rows[0]!.value).toBe("기다림");
  // 거둔 답은 왔고 목록을 다시 읽는 동안에는 보던 것이 그대로 있다.
  const reading = deferred<PersonMatch[]>();
  answers["people/matches"] = () => reading.promise;
  await press(match!.end);
  await press(yes());
  expect(match).toMatchObject({ title: "상대가 고를 차례예요", busy: true });
  await press(() => reading.reject(offline()));
  expect([match, matches.rows, matches.notice]).toEqual([null, [], "고른 시각을 거뒀어요."]);
  // 그 뒤에 온 부탁은 모른다고 계속 알린다.
  expect(matches.hint).toContain("마지막으로 확인한 약속 목록이에요");
});

it("목록을 다시 못 읽으면 마지막 것이라고 알리고, 보던 부탁이 끝났으면 더 고르지 못하게 한다", async () => {
  await openMatch(asked);
  await tap(FIRST);
  answers["people/matches"] = cut;
  await press(refreshPeople);
  expect(matches.hint).toMatch(
    /마지막으로 확인한 약속 목록이에요. 그 뒤에 온 부탁은 보이지 않아요/,
  );
  expect(match).toMatchObject({ choosing: true, canOffer: true });
  answers["people/matches"] = () => [];
  await press(refreshPeople);
  expect(matches.hint).not.toContain("마지막으로");
  expect(match).toMatchObject({ title: "이제 볼 수 없는 부탁이에요", choosing: false, times: [] });
  expect(match).toMatchObject({ canMore: false, canOffer: false, consent: "", limits: "" });
  expect(match!.leave).toBeUndefined();
  // 상대가 보낸 시각도 거둔다.
  await press(() => matches.close());
  answers["people/matches"] = () => [offered];
  await press(refreshPeople);
  await press(() => matches.open(matches.rows[0]!.match, "비"));
  expect(match!.times).toHaveLength(2);
  answers["people/matches"] = () => [];
  await press(refreshPeople);
  expect(match).toMatchObject({ title: "이제 볼 수 없는 부탁이에요", times: [], consent: "" });
});

it("고른 뒤 다시 열면 고른 것이 그대로 있고 더 찾지 않는다", async () => {
  await openMatch({ ...asked, state: "offered", times: [SECOND] });
  expect(match!.times.map(({ checked }) => checked)).toEqual([false, true]);
  expect(match).toMatchObject({ canMore: false, canOffer: false });
});

it("고르는 사이 지난 시각은 다시 읽어 고른 것에서 빼고, 끝난 부탁이면 읽은 뒤 닫는다", async () => {
  await openMatch(asked);
  await tap(FIRST);
  await tap(SECOND);
  Object.assign(answers, {
    "people/offerMatch": refuse(400, "BAD_REQUEST"),
    "people/matchTimes": () => ({ round: 1, times: [SECOND] }),
  });
  await press(match!.offer);
  expect(told()).toContain("그사이 지난 시각이 있어요");
  expect(match!.offerLabel).toBe("고른 시각 1개 보내기");
  answers["people/offerMatch"] = refuse(404, "NOT_FOUND");
  await press(match!.offer);
  expect(told()).toContain("이제 바꿀 수 없는 부탁이에요");
  expect(match).not.toBeNull();
  await press(tell.mock.lastCall![2]!);
  expect(match).toBeNull();
});

it("후보를 못 읽으면 까닭과 할 일을, 후보가 없으면 상대 사정을 짐작하지 않는 말을 보인다", async () => {
  answers["people/matchTimes"] = refuse(403, "MATCH_CALENDAR_OFF");
  await openMatch(asked);
  expect(match!.trouble).toContain("실험실");
  answers["people/matchTimes"] = () => ({ round: 2, times: [] });
  await press(match!.retry);
  expect(match).toMatchObject({ trouble: "", canMore: false, all: false });
  expect(match!.none).toBe(
    "두 달력에서 함께 비는 시간을 찾지 못했어요. 다른 날로 다시 부탁해 달라고 상대에게 이야기해 주세요.",
  );
  await press(match!.end);
  const { body } = confirm.mock.lastCall![0];
  expect(body).toContain("12월 25일(금) 21:00 전까지 답을 기다리는 것으로 보여요");
  expect(body).toContain("새로 부탁하면 거절한 것을 알 수 있어요");
  answers["people/endMatch"] = cut;
  await press(yes());
  expect(told()).toContain("이미 끝났을 수 있어요");
  expect(tell.mock.lastCall![2]).toBeDefined();
});

it("확정은 물어본 뒤 한 번만 하고, 목록을 다시 못 읽어도 잡았다고 보인다", async () => {
  await openMatch(offered);
  expect(match!.consent).toBe("누르면 두 사람의 이 앱 달력에 들어가요.");
  expect(match!.limits).toContain("구글 같은 다른 달력에는 넣지 않고");
  await tap(SECOND);
  expect(confirm.mock.lastCall![0]).toMatchObject({
    title: "12월 26일(토) 09:00~10:00에 잡을까요?",
    body: expect.stringContaining("두 사람의 이 앱 달력에 바로 들어가요"),
  });
  expect(calls("people/confirmMatch")).toEqual([]);
  answers["people/matches"] = cut;
  await press(yes(), yes());
  expect(calls("people/confirmMatch")).toEqual([{ id: "m1", time: SECOND }]);
  expect(match).toMatchObject({ title: "두 달력에 넣었어요", booked: true });
  expect(match!.leave).toBeUndefined();
  expect(match!.times).toEqual([{ key: SECOND, title: "12월 26일(토) 09:00~10:00" }]);
  await press(match!.openCalendar);
  expect(router.push).toHaveBeenCalledWith("/calendar");
});

it.each([
  ["답을 잃음", cut, "됐는지 확인하지 못했어요 이미 넣었을 수 있어요"],
  ["못 읽은 답", () => Promise.reject(new SyntaxError("English")), "이미 넣었을 수 있어요"],
  ["500", refuse(500, "INTERNAL_SERVER_ERROR"), "됐는지 확인하지 못했어요 이미 넣었을 수 있어요"],
  ["겹침", refuse(409, "MATCH_TIME_GONE"), "이 시간은 이제 안 돼요 목록을 다시 읽었어요"],
  ["내 사정", refuse(403, "MATCH_SHARED_SPACE"), "약속을 잡지 못했어요 이 연결을 저장한 공간을"],
  ["모르는 까닭", refuse(400), "약속을 잡지 못했어요 잠시 뒤"],
])("확정하지 못하면(%s) 목록을 다시 읽고 할 일을 알린다", async (_, answer, words) => {
  await openMatch(offered);
  answers["people/confirmMatch"] = answer;
  const reads = calls("people/matches").length;
  await tap(FIRST);
  await press(yes());
  expect(told()).toContain(words);
  expect(told()).not.toMatch(/바빠|바쁘|English|MATCH_/);
  expect(calls("people/matches").length).toBeGreaterThan(reads);
  expect(match!.consent).toContain("누르면 두 사람의");
  expect(tell.mock.lastCall![2]).toBeUndefined();
});

it("계정이 바뀐 뒤 온 확정의 답은 버린다", async () => {
  const answer = deferred<unknown>();
  answers["people/confirmMatch"] = () => answer.promise;
  await openMatch(offered);
  await tap(FIRST);
  await press(yes());
  api.generation = 2;
  await press(() => answer.resolve({ ok: true }));
  expect(match!.booked).toBe(false);
});

it("내일부터 7일을 권하고, 서버가 받는 30일 안에서만 고르게 한다", async () => {
  await startRequest();
  expect(request).toMatchObject({ canAsk: true, blocked: "", telling: "" });
  expect(request.shows).toMatch(/빈 시간이 몇 개 보여요.*거의 차 있으면 언제 바쁜지/);
  expect(request.notes).toMatch(/거절한 것을 알 수 있어요.\n.*다른 달력에는 넣지 않고/);
  const [first] = request.fields;
  expect(first!.choices[0]!.label).toBe("오늘 12월 23일(수)");
  expect(first!.choices.at(-1)!.label).toBe("1월 22일(금)");
  expect(request.range).toContain("12월 24일(목)부터 12월 30일(수)까지");
  await press(() => request.fields[2]!.onChange("90"));
  const reads = calls("people/matches").length;
  await press(request.submit, request.submit);
  expect(calls("people/matches").length).toBeGreaterThan(reads);
  const sent = { id: "p1", fromDay: "2026-12-24", days: 7, minutes: 90 };
  expect(calls("people/requestMatch")).toEqual([sent]);
  expect(closed.mock.lastCall![0]).toContain("알림은 오지 않으니");
  await press(() => first!.onChange("2027-01-20"));
  const { value, choices } = request.fields[1]!;
  expect([value, ...choices.map(({ label }) => label)]).toEqual(["3", "하루만", "2일", "3일"]);
  await press(() => first!.onChange("2026-12-23"));
  vi.setSystemTime("2026-12-23T15:30:00Z");
  await startRequest();
  expect(request.fields[0]!.value).toBe("2026-12-24");
});

/** 잰 값(`절반 넘게`의 기준은 달력이 40% 찬 때)에서 알려야 하는 것과 아닌 것. 2026-12-24는 목요일이다. */
it.each([
  ["09~21시 하루(54%)", {}, "2026-12-24", 1, 60, true],
  ["09~21시 이틀(13%)", {}, "2026-12-24", 2, 60, false],
  ["2시간 약속은 이틀도(59%)", {}, "2026-12-24", 2, 120, true],
  ["19~21시는 7일도(84%)", { startMinute: 1140 }, "2026-12-24", 7, 60, true],
  ["목요일만 정했으면 7일도 하루", { days: [4] }, "2026-12-24", 7, 60, true],
  ["오늘은 남은 시간만", { endMinute: 1380 }, "2026-12-23", 2, 60, true],
  ["맞는 요일이 없음", { days: [1] }, "2026-12-24", 1, 60, false],
] as const)("%s: 많이 드러나면 알린다", async (_, change, from, days, minutes, tells) => {
  const mine = { ...hours, ...change, days: [...("days" in change ? change.days : hours.days)] };
  await startRequest({ ...bea, settings: { ...bea.settings!, hours: mine } });
  await press(() => request.fields[0]!.onChange(from));
  await press(() => request.fields[1]!.onChange(String(days)));
  await press(() => request.fields[2]!.onChange(String(minutes)));
  expect(request.telling !== "").toBe(tells);
});

it("많이 드러나는 부탁은 알리고 물은 뒤 보낸다", async () => {
  await startRequest();
  await press(() => request.fields[1]!.onChange("1"));
  expect(request.telling).toContain("절반 넘게 짐작할 수 있어요");
  await press(request.submit);
  expect(confirm.mock.lastCall![0].body).toBe(request.telling);
  expect(calls("people/requestMatch")).toEqual([]);
  await press(yes());
  expect(calls("people/requestMatch")).toMatchObject([{ days: 1 }]);
});

it("지금과 같은 시각은 세지 않고, 창을 열어 둔 사이 줄어든 시간은 보낼 때 다시 센다", async () => {
  vi.setSystemTime("2026-12-23T01:59:30Z");
  await startRequest();
  await press(() => request.fields[0]!.onChange("2026-12-23"));
  await press(() => request.fields[1]!.onChange("1"));
  await press(() => request.fields[2]!.onChange("30"));
  // 11:00부터 20:30까지 20개.
  expect(request.telling).toBe("");
  vi.setSystemTime("2026-12-23T02:00:00Z");
  await press(request.submit);
  expect(confirm.mock.lastCall![0].body).toContain("절반 넘게 짐작할 수 있어요");
  expect(calls("people/requestMatch")).toEqual([]);
  // 묻는 창에서 기다리는 사이 마지막 시각이 지나도 보내지 않는다.
  vi.setSystemTime("2026-12-23T11:30:00Z");
  await press(yes());
  expect(told()).toMatch(/부탁하지 않았어요.*만날 수 있는 시각이 없어요/);
  expect(calls("people/requestMatch")).toEqual([]);
});

it("보여 주는 시간을 다시 읽는 사이 알릴 것이 생기면 보내지 않는다", async () => {
  vi.setSystemTime("2026-12-23T01:59:30Z");
  await startRequest();
  await press(() => request.fields[0]!.onChange("2026-12-23"));
  await press(() => request.fields[1]!.onChange("1"));
  await press(() => request.fields[2]!.onChange("30"));
  const reading = deferred<PersonConnection[]>();
  answers["people/list"] = () => reading.promise;
  await press(request.submit);
  expect(confirm).not.toHaveBeenCalled();
  vi.setSystemTime("2026-12-23T02:00:00Z");
  await press(() => reading.resolve(people));
  expect(told()).toMatch(/아직 부탁하지 않았어요.*안내를 읽고 다시 눌러 주세요/);
  expect(request.telling).toContain("절반 넘게 짐작할 수 있어요");
  answers["people/list"] = () => people;
  await press(request.submit);
  await press(yes());
  expect(calls("people/requestMatch")).toHaveLength(1);
});

it("보여 주는 시간을 다시 읽지 못하면 부탁했을 수도 있다고 하지 않는다", async () => {
  await startRequest();
  answers["people/list"] = cut;
  await press(request.submit);
  expect(told()).toMatch(/부탁하지 않았어요.*인터넷 연결을 확인하고 다시 눌러 주세요/);
  expect(tell.mock.lastCall![2]).toBeUndefined();
  expect(calls("people/requestMatch")).toEqual([]);
});

it("정한 요일과 시간에 맞는 시각이 없으면 부탁하지 못하게 한다", async () => {
  await startRequest({ ...bea, settings: { ...bea.settings!, hours: { ...hours, days: [1] } } });
  expect([request.nothing, request.telling === ""]).toEqual(["", false]);
  await press(() => request.fields[1]!.onChange("1"));
  expect(request.nothing).toContain("날을 늘리거나 약속 길이를 줄여 주세요");
  await press(request.submit);
  expect(calls("people/requestMatch")).toEqual([]);
});

it("창을 연 뒤 다른 기기에서 보여 주는 시간을 바꿨으면 보내지 않고 다시 보게 한다", async () => {
  await startRequest();
  const change = (next: object) => {
    people = [{ ...bea, settings: { ...bea.settings!, ...next } }];
  };
  change({ hours: { ...hours, startMinute: 1140 } });
  await press(request.submit);
  expect(calls("people/requestMatch")).toEqual([]);
  expect(told()).toMatch(/보여 주는 시간이 바뀌었어요.*아직 부탁하지 않았어요/);
  expect(closed).not.toHaveBeenCalled();
  await press(tell.mock.lastCall![2]!);
  expect(closed).toHaveBeenCalled();
  // 부르는 이름이나 요일을 누른 차례는 상관없다.
  change({ label: "비비", hours: { ...hours, days: [...hours.days].reverse() } });
  await press(request.submit);
  expect(calls("people/requestMatch")).toHaveLength(1);
});

it("날은 연결의 시간대로 세어 폰과 다르면 알리고, 이어지기 전에는 부탁할 수 없다", async () => {
  const away = { ...hours, timeZone: "Pacific/Kiritimati" };
  await startRequest({ ...bea, settings: { ...bea.settings!, hours: away } });
  expect(request.fields[0]!.value).toBe("2026-12-25");
  expect(request.range).toContain("시각은 이 폰의 Asia/Seoul 시간대로 보여요");
  await startRequest({ ...bea, state: "waiting" });
  expect(request.canAsk).toBe(false);
});

it.each([
  ["waiting", 25, true],
  ["offered", 25, true],
  ["closed", 25, true],
  ["closed", 23, false],
  ["booked", 25, false],
] as const)("%s이고 %i일에 끝나는 부탁이 새 부탁을 막는지: %s", async (state, day, blocks) => {
  await startRequest(bea, { ...asked, state, expiresAt: time(day, 1), times: [FIRST] });
  expect(request.blocked.includes("약속 부탁이 있어요")).toBe(blocks);
  await startRequest({ ...bea, id: "p2" });
  expect(request.blocked).toBe("");
});

it.each([
  [cut, "이미 부탁했을 수 있어요", true],
  [refuse(404, "NOT_FOUND"), "이미 끝난 연결이에요", true],
  [refuse(409, "MATCH_ALREADY_SENT"), "취소하거나 치운 뒤", true],
  [refuse(409, "MATCH_ALREADY_RECEIVED"), "먼저 답해 주세요", true],
  [refuse(429, "MATCH_DAILY_LIMIT"), "같은 사람에게 2번", false],
  [refuse(403, "MATCH_CALENDAR_OFF"), "캘린더를 켠 뒤", false],
  [refuse(422, "MATCH_TOO_MANY_ENTRIES"), "날을 줄이거나", false],
  [refuse(400, "BAD_REQUEST"), "30일 안의 날로", false],
])("부탁하지 못하면 까닭과 할 일을 알린다: %s", async (answer, words, closes) => {
  await startRequest();
  answers["people/requestMatch"] = answer;
  await press(request.submit);
  expect(told()).toContain(words);
  expect(told()).not.toMatch(/English|MATCH_/);
  expect(closed).not.toHaveBeenCalled();
  expect(reload).toHaveBeenCalled();
  expect(tell.mock.lastCall![2] !== undefined).toBe(closes);
});
