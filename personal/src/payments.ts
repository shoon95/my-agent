import { Problem } from "./domain";
import { today } from "./frequency";
import { setting, storeSetting } from "./settings";
import type { Store } from "./store";

/** ops/payments.py가 결제 메일에서 읽은 것. amount는 100배 한 금액이고, 금액이 없는 해지 메일은 0이다. */
type Paid = {
  name: string;
  domain: string;
  amount: number;
  currency: string;
  kind: "paid" | "regular" | "ended";
};
/** 번호가 low와 high 사이인 메일은 다 읽었다. */
type Read = { validity: string; low: number; high: number };
/** ops/inbox.py가 메일 목록 끝에 붙이는 것. */
type Batch = Read & { paid: (Paid & { at: number })[] };
/** told는 이 결제 뒤에 브리핑에서 말한 것이다. */
type Row = Paid & { id: number; day: string; hidden: number; told: string };
/** 결제 한 번. 메일이 두 통이면 ids도 둘이다. */
type Payment = Row & { ids: number[] };
/** 이어진 결제. next는 다음 예상일이고, 한 번뿐이라 주기를 모르면 없다. */
type Chain = { rows: Payment[]; last: Payment; unit: string; next?: string };

export const paymentSchema = [
  "CREATE TABLE IF NOT EXISTS payments(id INTEGER PRIMARY KEY, name TEXT NOT NULL, domain TEXT NOT NULL, amount INTEGER NOT NULL, currency TEXT NOT NULL, day TEXT NOT NULL, kind TEXT NOT NULL, hidden INTEGER NOT NULL DEFAULT 0, told TEXT NOT NULL DEFAULT '', UNIQUE(domain,name,currency,amount,day,kind))",
];

const dayMs = 86_400_000;
/** 매년 내는 것이 두 번 보이도록 13개월 전 메일까지 찾고, 찾은 것은 그 두 배를 둔다. */
const lookback = 400,
  kept = 800;
/** 예상일이 이만큼 지나도 결제 메일이 없으면 끝난 것으로 본다. */
const late = 7;
const oneYear = 372;
/** 다음 결제를 알리기 시작하는 날. 오른 금액은 결제하고 이만큼 안에만 알린다. */
const ahead = 3,
  recent = 7;
/** 결제 사이의 날수. 주말에 밀리거나 달이 짧은 것까지 넣는다. 매주는 우연히 맞기 쉬워 세 번부터다. */
const cycles = [
  { unit: "매주", from: 6, to: 8, least: 3 },
  { unit: "매달", from: 26, to: 34, least: 2 },
  { unit: "매년", from: 358, to: 372, least: 2 },
];
/** 결제를 대신 받는 곳. 같은 결제를 가게도 알려 오면 가게 것만 본다. */
const agents =
  /^(?:inicis|tosspayments|nicepay|kcp|danal|payco|kakaopay|paypal)\./;
const notice =
  "내일부터 받은 메일에서 정기 결제를 찾아볼게요. 영수증 같은 결제 메일에서 보낸 곳, 금액, 날짜를 찾아 저장하고 오늘 화면에 모아 보여 드려요. 이 일에는 AI 모델을 쓰지 않고, 찾은 내용도 AI 모델 회사로 보내지 않아요. 원하지 않으면 메일 연결을 해제해 주세요.";
export const paymentTitle = "정기 결제 (메일로 짐작한 날짜예요)";

/** 오늘 아직 결제 메일을 읽지 않았으면 읽을 곳. 처음에는 카드로 알리고 다음 날부터 읽는다. */
export function paidAsk(db: Store, now: number) {
  const { date, at } = today(db, now);
  const told = setting(db, "paidNotice");
  if (!told) {
    // 메일을 어떻게 읽는지 알리는 카드가 같은 날 둘이 되지 않게 한다.
    if (db.one("SELECT 1 FROM briefings WHERE kind='notice' AND at>=?", at(0)))
      return;
    db.atomic(() => {
      storeSetting(db, "paidNotice", date);
      db.write(
        "INSERT INTO briefings(id,text,at,kind) VALUES('payments',?,?,'notice')",
        notice,
        now,
      );
    });
    return;
  }
  const { day, ...read } = JSON.parse(setting(db, "paidRead") || "{}");
  if (told === date || day === date) return;
  return { paid: { since: now - lookback * dayMs, read } };
}

/** 읽은 메일에서 결제를 꺼내 저장한다. */
export function takePaid(db: Store, mails: object[], now: number) {
  const at = mails.findIndex((mail) => "paid" in mail);
  if (at < 0) return;
  const [{ paid, ...read }] = mails.splice(at, 1) as Batch[];
  const { date } = today(db, now);
  db.atomic(() => {
    for (const { name, domain, amount, currency, kind, at } of paid)
      db.write(
        "INSERT OR IGNORE INTO payments(name,domain,amount,currency,day,kind) VALUES(?,?,?,?,?,?)",
        ...[name, domain, amount, currency, today(db, at).date, kind],
      );
    db.write(
      "DELETE FROM payments WHERE day<?",
      today(db, now - kept * dayMs).date,
    );
    storeSetting(db, "paidRead", JSON.stringify({ day: date, ...read }));
    // 숨긴 것에 이어진 새 결제도 숨긴다. 숨길 때 있던 결제는 언젠가 지워진다.
    for (const { rows } of chains(db, date))
      if (rows.some((row) => row.hidden)) mark(db, rows, "hidden", 1);
  });
}
function mark(
  db: Store,
  rows: Payment[],
  column: "hidden" | "told",
  value: number | string,
) {
  for (const id of rows.flatMap((row) => row.ids))
    db.write(`UPDATE payments SET ${column}=? WHERE id=?`, value, id);
}
/** 메일 연결을 해제하면 찾은 것을 지난 브리핑 카드에서도 지운다. */
export function forgetPayments(db: Store) {
  db.write("DELETE FROM payments");
  db.write("DELETE FROM settings WHERE k='paidRead'");
  db.write(
    "UPDATE briefings SET text=rtrim(substr(text,1,instr(text,?1)-1),char(10)) WHERE kind='morning' AND instr(text,?1)",
    paymentTitle,
  );
  db.write(
    "DELETE FROM briefings WHERE kind='morning' AND NOT instr(text,char(10))",
  );
}

const days = (from: string, to: string) =>
  (Date.parse(to) - Date.parse(from)) / dayMs;
const month = (day: string) => day.slice(0, 7);
/** 그달의 date일. 그달에 없으면 말일이다. month는 0부터 세고 11을 넘으면 다음 해다. */
function dayOf(year: number, month: number, date: number) {
  const end = new Date(Date.UTC(year, month + 1, 0));
  if (date < end.getUTCDate()) end.setUTCDate(date);
  return end.toISOString().slice(0, 10);
}
const same = (a: Row, b: Row) =>
  a.amount === b.amount && a.currency === b.currency;
const cycleOf = ([a, b]: Row[]) => {
  const gap = days(a.day, b.day);
  return cycles.find(({ from, to }) => gap >= from && gap <= to);
};
/** 주기에 맞게 이어지는지. 이미 이어져 온 것이면 한 번은 메일이 없어도 된다. */
function follows(chain: Row[], part: Row[]) {
  const [from, to] = [chain.at(-1)!, part[0]];
  const cycle = chain[1] ? cycleOf(chain) : cycleOf([from, to]);
  if (!cycle || (part[1] && cycleOf(part) !== cycle)) return false;
  const gap = days(from.day, to.day);
  return [1, chain[1] ? 2 : 1].some(
    (n) => gap >= cycle.from * n && gap <= cycle.to * n,
  );
}
/** 앞의 결제에 주기와 금액이 맞는 것을 잇는다. 여럿이면 길게 이어진 쪽, 금액이 가까운 쪽이다. */
function join(parts: Payment[][], most: (chain: Row[]) => number) {
  const joined: Payment[][] = [];
  for (const part of parts) {
    const times = (chain: Row[]) => {
      const [a, b] = [chain.at(-1)!, part[0]];
      if (a.currency !== b.currency) return Infinity;
      return Math.max(a.amount, b.amount) / Math.min(a.amount, b.amount);
    };
    const [best] = joined
      .filter((chain) => follows(chain, part) && times(chain) <= most(chain))
      .sort((a, b) => b.length - a.length || times(a) - times(b));
    if (best) best.push(...part);
    else joined.push([...part]);
  }
  return joined;
}
function nextDay(rows: Row[], unit: string) {
  const { day } = rows.at(-1)!;
  const [year, month, date] = day.split("-").map(Number);
  if (unit === "매년") return dayOf(year + 1, month - 1, date);
  if (unit === "매주")
    return new Date(Date.parse(day) + 7 * dayMs).toISOString().slice(0, 10);
  // 31일에 내는 것은 짧은 달에는 말일에, 주말이면 며칠 뒤에 낸다. 지난 결제에 가장 많이 맞는 날을 고른다.
  const fits = (date: number) =>
    rows.filter(({ day }) => {
      const [year, month] = day.split("-").map(Number);
      return day === dayOf(year, month - 1, date);
    }).length;
  let on = 1;
  for (let n = 2; n <= 31; n++) if (fits(n) > fits(on)) on = n;
  for (let n = month - 1; ; n++) {
    const next = dayOf(year, n, on);
    if (days(day, next) > 15) return next;
  }
}

/** 한 곳에서 아직 내고 있는 정기 결제와, 정기 결제라고 하지만 한 번뿐인 결제를 찾는다. */
function chainsOf(all: Row[], date: string): Chain[] {
  const rows: Payment[] = [];
  for (const row of all.filter((r) => r.kind !== "ended")) {
    // 결제 안내와 영수증이 따로 온 것은 한 번이다.
    const twin = rows.find((r) => same(r, row) && days(r.day, row.day) <= 3);
    if (!twin) {
      rows.push({ ...row, ids: [row.id] });
      continue;
    }
    twin.ids.push(row.id);
    if (row.kind === "regular") twin.kind = "regular";
    twin.hidden ||= row.hidden;
    twin.told ||= row.told;
  }
  const exact = join(
    rows.map((row) => [row]),
    () => 1,
  );
  const regular = join(exact, (chain) => (chain[1] ? 2 : 1.15)).filter(
    (chain) => {
      if (chain.length < (chain[1] ? cycleOf(chain)!.least : 2)) return false;
      if (chain.some((r) => r.kind === "regular")) return true;
      // 자주 사는 가게에서는 날짜와 금액이 우연히 맞는다. 그곳의 결제가 거의 이것뿐이고, 두 번이면 금액도 같아야 한다.
      const others = rows.filter(
        (r) => r.day >= chain[0].day && !chain.includes(r),
      );
      return (
        others.length < chain.length && (!!chain[2] || same(chain[0], chain[1]))
      );
    },
  );
  const found: Chain[] = regular.map((chain) => {
    const { unit } = cycleOf(chain)!;
    return {
      ...{ rows: chain, last: chain.at(-1)!, unit },
      next: nextDay(chain, unit),
    };
  });
  const once = rows.findLast(
    (r) =>
      r.kind === "regular" &&
      regular.every((chain) => r.day > chain[0].day && !chain.includes(r)),
  );
  if (once) found.push({ rows: [once], last: once, unit: "" });
  const live = found.filter(({ last, next }) =>
    next ? days(next, date) <= late : days(last.day, date) <= oneYear,
  );
  return live.filter(
    ({ last }) =>
      !all.some(
        (r) =>
          r.kind === "ended" &&
          r.day >= last.day &&
          // 금액이 없는 해지 메일은 그곳에 하나뿐일 때만 무엇이 끝났는지 안다.
          (r.amount ? same(r, last) : live.length === 1),
      ),
  );
}
function chains(db: Store, date: string) {
  const all: Row[] = db.all("SELECT * FROM payments ORDER BY day, id");
  const shops = all.filter((row) => !agents.test(row.domain));
  const rows = all.filter(
    (row) =>
      !agents.test(row.domain) ||
      !shops.some((r) => same(r, row) && Math.abs(days(r.day, row.day)) <= 1),
  );
  // 이 영수증은 여러 가게의 것이 한 주소에서 오고, 보낸 이름이 가게다.
  const place = ({ domain, name }: Row) =>
    domain === "stripe.com" ? domain + "/" + name : domain;
  return [...new Set(rows.map(place))]
    .flatMap((at) =>
      chainsOf(
        rows.filter((row) => place(row) === at),
        date,
      ),
    )
    .sort((a, b) => (a.next ?? "~").localeCompare(b.next ?? "~"));
}

const won = (amount: number, currency: string) =>
  currency === "KRW"
    ? (amount / 100).toLocaleString("ko-KR") + "원"
    : (amount / 100).toLocaleString("ko-KR", { style: "currency", currency });
const cost = ({ amount, currency }: Row) => won(amount, currency);
/** 반년 넘게 떨어진 날에는 해도 적는다. */
function dated(day: string, date: string) {
  const [year, month, on] = day.split("-").map(Number);
  const far = Math.abs(days(day, date)) > 180 ? `${year}년 ` : "";
  return `${far}${month}월 ${on}일`;
}
/** 오늘 화면에 보일 목록. 글은 여기서 모두 만든다. */
export function payments(db: Store, now: number) {
  const { date } = today(db, now);
  const all = chains(db, date);
  const isHidden = ({ rows }: Chain) => rows.some((row) => row.hidden);
  const items = (list: Chain[]) =>
    list.map(({ rows, last, unit, next }) => ({
      id: rows[0].id,
      name: last.name,
      detail: next
        ? `${unit} ${cost(last)} · 다음 예상 ${dated(next, date)}`
        : `${cost(last)} · 아직 한 번뿐이에요`,
      basis:
        rows
          .slice(-3)
          .map((row) => dated(row.day, date))
          .join(", ") + " 메일",
    }));
  const seen = all.filter((chain) => !isHidden(chain));
  const regular = seen.filter((chain) => chain.next);
  const total = new Map([["KRW", 0]]);
  const add = ({ amount, currency }: Row) =>
    total.set(currency, (total.get(currency) ?? 0) + amount);
  for (const { rows, last, unit, next } of regular) {
    rows.filter((row) => month(row.day) === month(date)).forEach(add);
    for (let day = next!; month(day) === month(date);) {
      add(last);
      day = nextDay([...rows, { ...last, day }], unit);
    }
  }
  return {
    total: [...total]
      .filter(([, sum]) => sum)
      .map(([currency, sum]) => won(sum, currency))
      .join(" + "),
    regular: items(regular),
    maybe: items(seen.filter((chain) => !chain.next)),
    hidden: items(all.filter(isHidden)),
  };
}
export function hidePayment(
  db: Store,
  id: unknown,
  hidden: unknown,
  now: number,
) {
  const chain = chains(db, today(db, now).date).find(({ rows }) =>
    rows.some((row) => row.ids.includes(Number(id))),
  );
  if (!chain || typeof hidden !== "boolean")
    throw new Problem("정기 결제를 찾지 못했어요. 목록을 다시 열어 주세요.");
  mark(db, chain.rows, "hidden", Number(hidden));
}

/** 아침 브리핑에 쓸 줄. 곧 낼 것은 결제마다 한 번, 오른 금액도 한 번 알린다. */
export function duePayments(db: Store, now: number) {
  const { date } = today(db, now);
  return chains(db, date).flatMap(({ rows, last, unit, next }) => {
    if (!next || rows.some((row) => row.hidden)) return [];
    const left = days(date, next);
    const soon = left >= 0 && left <= ahead && last.told !== "soon";
    const [first, before = first] = rows.slice(-3, -1);
    // 쓴 만큼 내는 요금은 매달 오르내려, 같은 금액이 이어지다 오른 것만 알린다.
    const steady = unit === "매년" || (before !== first && same(first, before));
    const raised =
      steady &&
      !last.told &&
      last.amount > before.amount &&
      days(last.day, date) <= recent;
    if (!soon && !raised) return [];
    const line = [
      last.name,
      cost(last) + (raised ? ` (${cost(before)}에서 올랐어요)` : ""),
      ...(soon ? [`${dated(next, date)} 결제 예상`] : []),
    ].join(" · ");
    return [{ line, last, told: soon ? "soon" : "raised" }];
  });
}
export function settlePayments(db: Store, due: ReturnType<typeof duePayments>) {
  for (const { last, told } of due) mark(db, [last], "told", told);
}
/** 결제 항목을 뺀 브리핑. 모델이 읽는 곳에는 이것을 쓴다. */
export function withoutPayments(text: string) {
  return text.split("\n\n" + paymentTitle)[0];
}
