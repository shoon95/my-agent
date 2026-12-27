import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { pruneTransient } from "../src/continuity";
import { takePaid } from "../src/payments";
import { dashboard, planAction, reviewWithMail } from "../src/planner";
import { setting, storeSetting } from "../src/settings";
import { Mailbox } from "../src/sources";
import { Store } from "../src/store";
import "./birthdays.test";
import "./travel.test";

const korea = (day: string, time = "08:00") =>
  Date.parse(`${day.length > 5 ? day : "2026-" + day}T${time}:00+09:00`);
/** "a.com regular 9900 11-05 12-05, ended 0 12-10"처럼 적은 결제 메일. 적지 않은 것은 앞의 것과 같다. */
function bills(text: string) {
  let [domain, currency] = ["a.com", "KRW"];
  return text.split(", ").flatMap((part) => {
    let [kind, amount] = ["paid", 0];
    return part.split(" ").flatMap((word) => {
      if (word.includes(".c")) domain = word;
      else if (/^[A-Z]+$/.test(word)) currency = word;
      else if (/^[a-z]+$/.test(word)) kind = word;
      else if (!/-/.test(word)) amount = Math.round(Number(word) * 100);
      else {
        const name = domain.split(".")[0];
        return { name, domain, amount, currency, kind, at: korea(word) };
      }
      return [];
    });
  });
}
const batch = (text: string) => ({
  ...{ paid: bills(text), validity: "7", low: 1, high: 9 },
});

/** 가상 시계로 도는 진짜 메일함. 메일 서버 자리에는 정해 둔 결제가 있다. */
async function home(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: korea("12-19") });
  const dir = mkdtempSync("/tmp/payments-");
  const db = new Store(":memory:");
  t.after(() => {
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const state = { bills: "", asks: [] as any[], reading: () => {} };
  const mailbox = new Mailbox(db, dir, "me", "fake", async (_, asked) => {
    const { paid } = asked as { paid?: object };
    state.asks.push(paid);
    state.reading();
    return paid ? ([batch(state.bills)] as any[]) : [];
  });
  const link = { mail: "example@naver.com", password: "notARealSecret" };
  const attach = () => mailbox.check({ action: "attachMail", ...link });
  await attach();
  const at = async (day: string, time?: string) => {
    t.mock.timers.setTime(korea(day, time));
    await reviewWithMail(db, mailbox, Date.now(), async () => ({ entries: [] }));
    return state.asks.at(-1);
  };
  const cards = (kind: string) =>
    dashboard(db).feed.filter((card) => card.kind === kind);
  return { db, state, mailbox, attach, at, cards };
}

test("payment mail is read once a day, only after a card says so on a day of its own", async (t) => {
  const { db, state, mailbox, attach, at, cards } = await home(t);
  assert.equal(await at("12-20"), undefined);
  assert.equal(cards("notice").length, 1);
  assert.equal(await at("12-21"), undefined);
  assert.equal(await at("12-21", "09:00"), undefined);
  assert.match(cards("notice")[0].text, /정기 결제를 .* 보내지 않아요/);
  state.bills = "9900 11-05 12-05";
  const since = korea("12-22") - 400 * 86_400_000;
  assert.deepEqual(await at("12-22"), { since, read: {} });
  assert.equal(await at("12-22", "09:00"), undefined);
  assert.equal(dashboard(db).payments.regular.length, 1);
  const read = { validity: "7", low: 1, high: 9 };
  t.mock.timers.setTime(korea("12-23", "07:00"));
  await mailbox.check({ action: "checkMail" });
  assert.equal(state.asks.at(-1), undefined);
  assert.deepEqual((await at("12-23"))?.read, read);
  assert.equal(cards("notice").length, 2);
  // 읽는 사이에 연결을 해제하면 읽은 것도 버린다.
  state.reading = () => mailbox.disconnect();
  assert.deepEqual((await at("12-24"))?.read, read);
  assert.deepEqual(db.all("SELECT * FROM payments"), []);
  assert.equal(setting(db, "paidRead"), "");
  state.reading = () => {};
  t.mock.timers.setTime(korea("12-24", "10:00"));
  await attach();
  assert.deepEqual((await at("12-25"))?.read, {});
});

test("the two cards about reading mail never come on the same day", async (t) => {
  const { db, at, cards } = await home(t);
  storeSetting(db, "morningHour", "10");
  await at("12-20", "09:00");
  assert.match(cards("notice")[0].text, /정기 결제/);
  await at("12-20", "10:00");
  assert.equal(cards("notice").length, 1);
  await at("12-21", "10:00");
  assert.equal(cards("notice").length, 2);
});

test("payments older than 800 days go away even when no mail is read", () => {
  const db = new Store(":memory:");
  takePaid(db, [batch("9900 12-05")], korea("12-19"));
  const left = (now: number) => {
    pruneTransient(db, now);
    return db.all("SELECT * FROM payments").length;
  };
  assert.equal(left(korea("2029-02-12", "23:59")), 1);
  assert.equal(left(korea("2029-02-13", "00:01")), 0);
  // 800일 사이에 서머타임이 끝나면 하루가 24시간보다 길다.
  storeSetting(db, "timezone", "America/New_York");
  takePaid(db, [batch("9900 10-25")], korea("12-19"));
  assert.equal(db.one("SELECT day FROM payments").day, "2026-10-24");
  assert.equal(left(Date.parse("2029-01-01T23:30:00-05:00")), 1);
  assert.equal(left(Date.parse("2029-01-02T00:01:00-05:00")), 0);
  db.db.close();
});

test("payments that keep a rhythm and an amount are regular, and the next day is guessed", () => {
  const cases = [
    ["9900 11-05 12-05", "매달 9,900원 · 다음 예상 1월 5일"],
    ["9900 09-30 10-31 11-30", "매달 9,900원 · 다음 예상 12월 31일"],
    ["9900 10-05 11-05 12-07", "매달 9,900원 · 다음 예상 1월 5일"],
    ["9900 10-05 11-05 12-04", "매달 9,900원 · 다음 예상 1월 5일"],
    ["USD 35.88 2025-12-03 12-03", "매년 US$35.88 · 다음 예상 2027년 12월 3일"],
    ["5000 12-11 12-18", ""],
    ["5000 12-04 12-11 12-18", "매주 5,000원 · 다음 예상 12월 25일"],
    ["59000 12-05", ""],
    ["regular 9900 12-05", "9,900원 · 아직 한 번뿐이에요"],
    // 금액이 조금씩 다르면 세 번부터다. 쓴 만큼 내는 요금이 그렇다.
    ["9900 11-05, 10500 12-05", ""],
    ["9900 10-05, 31000 11-05, 18000 12-05", ""],
    ["9900 10-05, USD 9900 11-05, KRW 9900 12-05", ""],
    [
      "51000 10-05, 51900 11-05, 52800 12-05",
      "매달 52,800원 · 다음 예상 1월 5일",
    ],
    // 자주 사는 가게에서 우연히 맞은 것.
    ["9900 11-05 12-05, 31000 11-09, 18000 11-20", ""],
    // 끊긴 지 오래된 것과, 메일이 한 번 빠진 것.
    ["9900 10-05 11-05", ""],
    ["9900 09-05 10-05 12-05", "매달 9,900원 · 다음 예상 1월 5일"],
    // 안내와 영수증이 두 통 왔거나, 결제를 대신 받는 곳도 알려 왔다.
    ["9900 11-05 11-06 12-05 12-06", "매달 9,900원 · 다음 예상 1월 5일"],
    [
      "9900 11-05 12-05, inicis.com 9900 11-05 12-05",
      "매달 9,900원 · 다음 예상 1월 5일",
    ],
    // 해지, 환불, 다른 것의 환불, 해지했다 다시 낸 것.
    ["regular 9900 11-05 12-05, ended 0 12-10", ""],
    ["regular 9900 11-05 12-05, ended 9900 12-06", ""],
    [
      "regular 9900 11-05 12-05, ended 3000 12-06",
      "매달 9,900원 · 다음 예상 1월 5일",
    ],
    [
      "regular 9900 11-05 12-05, ended 0 11-10",
      "매달 9,900원 · 다음 예상 1월 5일",
    ],
  ];
  const found = (text: string, today: string) => {
    const db = new Store(":memory:");
    takePaid(db, [batch(text)], korea(today));
    const { regular, maybe } = dashboard(db, korea(today)).payments;
    db.db.close();
    return [...regular, ...maybe].map((item) => item.detail).join();
  };
  for (const [text, want] of cases)
    assert.equal(found(text, "12-20"), want, text);
  const winter = found("9900 2026-12-31 2027-01-31", "2027-02-10");
  assert.equal(winter, "매달 9,900원 · 다음 예상 2월 28일");
});

test("the list adds up this month by currency, and what is hidden stays hidden", (t) => {
  const db = new Store(":memory:");
  t.after(() => db.db.close());
  const [now, later] = [korea("12-20"), korea("2027-01-10")];
  const netflix = "netflix.com regular 17000 10-03 11-03 12-03";
  const others = "b.com 5000 10-27 11-27, c.com USD 20 11-05 12-05";
  takePaid(db, [batch(`${netflix}, ${others}`)], now);
  const list = (at = now) => dashboard(db, at).payments;
  const names = (items: { name: string }[]) => items.map((x) => x.name).join();
  assert.equal(list().total, "22,000원 + US$20.00");
  assert.equal(names(list().regular), "b,netflix,c");
  assert.equal(list().regular[1].basis, "10월 3일, 11월 3일, 12월 3일 메일");
  const { id } = list().regular[1];
  const hide = (hidden: unknown, which = id) =>
    planAction(db, { action: "hidePayment", id: which, hidden }, now);
  hide(true);
  assert.equal(list().total, "5,000원 + US$20.00");
  assert.equal(names(list().hidden), "netflix");
  // 금액이 오른 새 결제가 와도 숨긴 채다.
  takePaid(db, [batch("netflix.com regular 19000 2027-01-03")], later);
  assert.match(list(later).hidden[0].detail, /19,000원 · 다음 예상 2월 3일/);
  assert.doesNotMatch(names(list(later).regular), /netflix/);
  // 숨길 때 있던 결제는 언젠가 지워지므로 새 결제에도 숨김을 적는다.
  assert.equal(
    db.one("SELECT min(hidden) h FROM payments WHERE day>2027").h,
    1,
  );
  hide(false);
  assert.match(names(list(later).regular), /netflix/);
  assert.throws(() => hide(true, 999), /찾지 못했어요/);
  assert.throws(() => hide("yes"), /찾지 못했어요/);
});

test("the briefing tells the next payment once and a raise once, and no model reads it", async (t) => {
  const { db, state, mailbox, at, cards } = await home(t);
  storeSetting(db, "paidNotice", "2026-12-01");
  const told = async (day: string) => {
    const before = cards("morning").length;
    await at(day);
    const [card] = cards("morning").slice(0, cards("morning").length - before);
    return card?.text.split("\n").slice(3).join() ?? "";
  };
  state.bills =
    "netflix.com regular 17000 09-24 10-24 11-24, e.com 1 10-24 11-24";
  assert.equal(await told("12-20"), "");
  const { id } = dashboard(db).payments.regular.find((x) => x.name === "e")!;
  planAction(db, { action: "hidePayment", id, hidden: true });
  const soon = "- netflix · 17,000원 · 12월 24일 결제 예상";
  assert.equal(await told("12-21"), soon);
  assert.equal(await told("12-22"), "");
  const three = ["b", "c", "d"]
    .map((x) => `${x}.com 1000 10-27 11-27`)
    .join(", ");
  state.bills = "netflix.com regular 21000 12-24, " + three;
  const line = (name: string) => `- ${name} · 1,000원 · 12월 27일 결제 예상,`;
  const lines = line("b") + line("c") + line("d") + "- 그 밖에 1개";
  assert.equal(await told("12-25"), lines);
  const raised = "- netflix · 21,000원 (17,000원에서 올랐어요)";
  assert.equal(await told("12-26"), raised);
  assert.equal(await told("12-27"), "");
  // 모델이 읽는 대화와 지난 카드에는 없고, 연결을 해제하면 카드에서도 지운다.
  assert.deepEqual(db.all("SELECT * FROM messages"), []);
  planAction(db, { action: "goal", text: "발표" });
  await at("12-27", "13:00");
  const asked = db.claim("server")!.request;
  assert.match(asked, /아침 브리핑/);
  assert.doesNotMatch(asked, /netflix|결제 예상/);
  mailbox.disconnect();
  assert.deepEqual(cards("morning"), []);
});
