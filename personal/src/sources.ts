import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { setTimeout as pause } from "node:timers/promises";
import type { Store } from "./store";
import { clean, Problem, restricted } from "./domain";
import { remember, invalidateContext } from "./continuity";
import { forgetPayments, paidAsk, takePaid } from "./payments";
import { takeAnswered } from "./nudges";
import { endOutage, outageRule, outageTold, reportOutage } from "./notices";
import { setting, wake } from "./settings";
import type { SentRow } from "./promises";
import { settleSent, type SentAsk } from "./unanswered";

type Credentials = { mail: string; password: string };
// 앱 비밀번호를 누가 갖고 있는지. 폰 보관이면 서버에는 주소만 있다.
type Link = { keeper: "server" } | { keeper: "phone"; mail: string };
// 폰에 비밀번호를 요청하고 답을 기다리는 한 건. 답이든 중단이든 한 번만 끝난다.
type Loan = {
  id: string;
  lend: (password: string) => void;
  end: (reason: Problem) => void;
};
class PhoneAway extends Problem {}
// 메일 서버가 로그인을 받아 주지 않았다. 사용자가 고쳐야 다시 된다.
export class LoginRefused extends Problem {}
type MailFile = { part: string; name: string; size: number; kind: string };
// 첨부가 있는 메일에만 있다. 메일함의 validity와 uid가 함께 메일 하나를 가리킨다.
type Listed = { uid: string; validity: string; at: number; files: MailFile[] };
type Preview = { sender: string; title: string; excerpt: string };
// 받은 메일 뒤에, 물었을 때만 보낸 메일이 붙는다.
type Received = Preview & Partial<Listed>;
type Row = Received | SentRow;
const isSent = (row: Row): row is SentRow => "to" in row;
type Opened =
  | { problem: string }
  | { text: string; cut: boolean }
  | { image: string }
  | { data: string };
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export function deviceInput(db: Store, b: Record<string, unknown>) {
  if (!["notification", "contact", "calendar", "sms"].includes(String(b.kind)))
    throw new Problem("지원하지 않는 자료예요.");
  const label = clean(b.label, 75),
    text = clean(b.text, 700);
  if (b.kind !== "contact" && restricted.test(label + " " + text))
    throw new Problem("인증·금융 정보가 의심돼 저장하지 않았어요.");
  const kind = String(b.kind);
  if (
    kind === "notification" &&
    !/^(배송|마감|일정|개발 작업) (지연|취소|변경|예정|실패)( 내일)?( ([01]?\d|2[0-3]):[0-5]\d)?$/.test(
      text,
    )
  )
    throw new Problem("알림에서 필요한 사건만 보낼 수 있어요.");
  const slot = kind === "notification" ? Math.floor(Date.now() / 900000) : 0;
  if (
    remember(
      db,
      hash(JSON.stringify([kind, label, text, slot])),
      kind,
      label,
      text,
    )
  )
    wake(db);
}
function runInbox(file: string, request: object, maxBuffer: number) {
  return new Promise<any>((resolve, reject) => {
    const process = execFile(
      "python3",
      ["-B", file],
      { timeout: 38000, maxBuffer },
      (err, stdout) => {
        if (err)
          return reject(
            err.code === 2
              ? new LoginRefused(
                  "네이버의 IMAP 설정과 앱 비밀번호를 확인해 주세요.",
                )
              : new Problem(
                  "메일 서버에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.",
                ),
          );
        try {
          resolve(JSON.parse(stdout));
        } catch {
          reject(new Problem("메일을 읽지 못했어요."));
        }
      },
    );
    process.stdin?.on("error", () => {}).end(JSON.stringify(request));
  });
}
async function queryMailbox(
  file: string,
  c: Credentials,
  query: string,
  sent?: SentAsk,
): Promise<Row[]> {
  const rows = await runInbox(file, { ...c, query, sent }, 300000);
  if (!Array.isArray(rows)) throw new Problem("메일 목록을 읽지 못했어요.");
  return rows;
}
// 열 수 없는 까닭. 글과 사진의 상한은 ops/inbox.py의 LIMITS와 같다.
const fileProblems: Record<string, string> = {
  unsupported:
    "아직 읽지 못하는 형식이에요. 글(txt, csv, md, json, ics)과 사진(jpg, png)만 읽을 수 있어요. PDF, Word, Excel 파일은 내려받아 봇 대화에 붙여 주세요.",
  big: "너무 커서 열지 않았어요. 글은 1MB, 사진은 5MB와 5,000만 화소까지 읽을 수 있어요.",
  broken: "읽지 못했어요. 파일이 깨졌거나 이름과 다른 형식이에요.",
  gone: "메일함에서 찾지 못했어요. 메일이 지워졌거나 옮겨졌는지 확인해 주세요.",
};
// 대표 비서는 봇의 컴퓨터에서 읽는다. 그 컴퓨터에 읽는 도구가 있는 형식만 받는다.
const wholeKinds =
  /\.(?:pdf|docx|xlsx|pptx|txt|csv|tsv|md|log|json|ics|jpe?g|png)$/i;
// ops/inbox.py의 WHOLE과 같다.
const wholeLimit = 25 * 1024 * 1024;
const wholeProblems: Record<string, string> = {
  ...fileProblems,
  hwp: "한글 파일이라 열지 못했어요. 봇의 컴퓨터에 한글 파일을 읽는 도구가 없어요. PDF나 Word로 받으면 읽을 수 있어요.",
  unsupported:
    "읽지 못하는 형식이에요. PDF, Word(docx), Excel(xlsx), PowerPoint(pptx), 글, 사진(jpg, png)을 읽을 수 있어요.",
  big: "너무 커서 열지 않았어요. 25MB까지 읽을 수 있어요.",
};
function wholeProblem(file: { name: string; size: number }) {
  if (/\.hwpx?$/i.test(file.name)) return "hwp";
  if (!wholeKinds.test(file.name)) return "unsupported";
  return file.size > wholeLimit ? "big" : "";
}
const unlisted =
  "그 첨부를 찾지 못했어요. 메일을 다시 확인한 뒤 물어봐 주세요.";
const badCredentials = "네이버 메일 주소와 앱 비밀번호를 입력하세요.";
function appPassword(value: unknown) {
  const password = clean(value, 100).replace(/ /g, "");
  if (!/^[a-zA-Z0-9]{8,64}$/.test(password)) throw new Problem(badCredentials);
  return password;
}
export class Mailbox {
  /** 연결을 해제할 때마다 바뀐다. 그 전에 읽은 메일은 쓰지 않는다. */
  version = 0;
  private busy = false;
  private loan: Loan | null = null;
  private lastTry = 0;
  private readonly path: string;
  private readonly keyFile: string;
  constructor(
    private db: Store,
    folder: string,
    private account: string,
    private script: string,
    private query = queryMailbox,
    private askPhone: (request: string) => void = () => {},
    private wait = 20000,
    private refusalPause = outageRule.refusalPause,
  ) {
    this.path = join(folder, "mail.private");
    this.keyFile = join(folder, "mail.key");
  }
  private link(): Link | null {
    if (existsSync(this.path)) return { keeper: "server" };
    const mail = setting(this.db, "mailPhone");
    return mail ? { keeper: "phone", mail } : null;
  }
  status() {
    const keeper = this.link()?.keeper ?? null;
    return {
      connected: keeper !== null,
      keeper,
      busy: this.busy,
      last:
        Number(
          this.db.one("select v from settings where k='mailChecked'")?.v,
        ) || 0,
      error: this.db.one("select v from settings where k='mailError'")?.v || "",
    };
  }
  /** 지금 연결된 메일 주소. 비밀번호는 내주지 않는다. */
  connectedMail(): string | null {
    const link = this.link();
    if (!link) return null;
    return link.keeper === "phone" ? link.mail : this.read().mail;
  }
  private key() {
    if (!existsSync(this.keyFile))
      writeFileSync(this.keyFile, randomBytes(32), { mode: 0o600, flag: "wx" });
    return readFileSync(this.keyFile);
  }
  private read(): Credentials {
    const packet = readFileSync(this.path);
    const cipher = createDecipheriv(
      "aes-256-gcm",
      this.key(),
      packet.subarray(0, 12),
    );
    cipher.setAAD(Buffer.from(this.account));
    cipher.setAuthTag(packet.subarray(12, 28));
    return JSON.parse(
      Buffer.concat([
        cipher.update(packet.subarray(28)),
        cipher.final(),
      ]).toString(),
    );
  }
  private save(c: Credentials) {
    const iv = randomBytes(12),
      cipher = createCipheriv("aes-256-gcm", this.key(), iv);
    cipher.setAAD(Buffer.from(this.account));
    const data = Buffer.concat([
      cipher.update(JSON.stringify(c)),
      cipher.final(),
    ]);
    writeFileSync(this.path, Buffer.concat([iv, cipher.getAuthTag(), data]), {
      mode: 0o600,
      flag: "wx",
    });
  }
  private resting() {
    return this.lastTry > Date.now() - 3000;
  }
  private borrow() {
    return new Promise<string>((resolve, reject) => {
      const close = () => {
        clearTimeout(timer);
        this.loan = null;
      };
      const loan: Loan = {
        id: randomUUID(),
        lend: (password) => {
          close();
          resolve(password);
        },
        end: (reason) => {
          close();
          reject(reason);
        },
      };
      const timer = setTimeout(
        () => loan.end(new PhoneAway("폰이 연결되면 메일을 확인할게요.")),
        this.wait,
      );
      this.loan = loan;
      this.askPhone(loan.id);
    });
  }
  // 확인이 진행 중일 때 오는 답이라 busy와 3초 제한을 보지 않는다.
  // 형식이 틀린 답은 거절하고 남은 시간 동안 계속 기다린다.
  lend(b: Record<string, unknown>) {
    if (!this.loan || b.request !== this.loan.id)
      throw new Problem("이미 끝난 요청이에요.");
    this.loan.lend(appPassword(b.password));
  }
  // 폰이 신호 통로에 연결될 때마다 부른다. 진행 중인 요청은 그 폰에 다시 알린다.
  // 놓친 정기 확인은 표시를 먼저 지워 한 번만 다시 하고, 다시 했으면 true를 준다.
  // 비밀번호가 없다고 알린 폰(keeps=false)은 도울 수 없어 그 한 번을 쓰지 않는다.
  async phoneConnected(tell: (request: string) => void, keeps = true) {
    if (this.loan) tell(this.loan.id);
    if (!keeps || this.busy || this.resting()) return false;
    if (!setting(this.db, "mailMissed")) return false;
    this.db.write("delete from settings where k='mailMissed'");
    if (setting(this.db, "proactive") === "off") return false;
    await this.check({ action: "checkMail" }).catch(() => {});
    return true;
  }
  private async credentials(link: Link, given?: string) {
    if (link.keeper === "server") return this.read();
    return { mail: link.mail, password: given ?? (await this.borrow()) };
  }
  // 목록에 있는 첨부 하나를 그때 받는다. 내용과 비밀번호는 저장하지 않는다.
  // whole이면 풀지 않은 파일을 준다. 봇의 컴퓨터에서 읽을 때 쓴다.
  async open(id: unknown, whole = false) {
    const file = this.db.one(
      "SELECT uid,validity,part,name,size,kind,datetime(at/1000,'unixepoch','+9 hours') receivedKST FROM mail_files WHERE id=?",
      String(id),
    );
    const link = this.link();
    if (!file || !link) throw new Problem(unlisted);
    const { uid, validity, receivedKST, ...wanted } = file;
    const problems = whole ? wholeProblems : fileProblems;
    const refuse = (problem: string) =>
      new Problem("‘" + file.name + "’ 첨부는 " + problems[problem]);
    const listed = whole ? wholeProblem(file) : file.kind;
    if (problems[listed]) throw refuse(listed);
    if (this.busy)
      throw new Problem("메일을 확인 중이에요. 잠시 뒤 다시 물어봐 주세요.");
    this.busy = true;
    const request = { uid, validity, file: wanted, ...(whole && { whole }) };
    try {
      const opened: Opened = await runInbox(
        this.script,
        { ...(await this.credentials(link)), ...request },
        // 25MB는 base64로 35MB다.
        whole ? 36_000_000 : 8_000_000,
      );
      // 받는 사이에 메일을 지우거나 연결을 해제하면 목록에서도 빠진다.
      if (!this.db.one("SELECT 1 FROM mail_files WHERE id=?", String(id)))
        throw new Problem(unlisted);
      if ("problem" in opened) {
        if (opened.problem === "gone")
          this.db.write(
            "DELETE FROM mail_files WHERE uid=? AND validity=?",
            uid,
            validity,
          );
        throw refuse(opened.problem);
      }
      return { name: file.name as string, receivedKST, ...opened };
    } catch (e) {
      if (e instanceof PhoneAway)
        throw new Problem(
          "휴대폰에 연결하지 못해 첨부를 열지 못했어요. 앱을 연 뒤 다시 물어봐 주세요.",
        );
      throw e;
    } finally {
      this.busy = false;
    }
  }
  disconnect() {
    this.version++;
    this.loan?.end(new Problem("메일 연결을 해제했어요."));
    rmSync(this.path, { force: true });
    rmSync(this.keyFile, { force: true });
    this.db.write("delete from mail_notices");
    this.db.write("delete from inputs where kind='mail'");
    this.db.write("delete from promises where room is null");
    this.db.write("delete from nudges");
    this.db.write(
      "delete from settings where k in ('mailChecked','mailError','mailPhone','mailMissed') or k like 'mailOmit/%'",
    );
    endOutage(this.db, "mail");
    forgetPayments(this.db);
    invalidateContext(this.db);
  }
  private async fetch(
    c: Credentials,
    search: string,
    tries: number,
    sent?: SentAsk,
  ) {
    const version = this.version;
    for (let left = tries; ;) {
      try {
        return await this.query(this.script, c, search, sent);
      } catch (e) {
        if (!(e instanceof LoginRefused) || --left < 1) throw e;
        await pause(this.refusalPause);
        // 기다리는 사이 연결을 해제했으면 그 비밀번호를 다시 쓰지 않는다.
        if (version !== this.version) throw e;
      }
    }
  }
  // sent를 주면 같은 연결에서 보낸 편지함도 살펴, 답을 보지 못한 메일과 약속을 찾을 메일을 돌려준다.
  async check(
    b: Record<string, unknown> = {},
    sent?: SentAsk,
  ): Promise<SentRow[]> {
    if (!this.account.trim())
      throw new Problem("소유자 연결이 끝난 뒤 메일을 연결해 주세요.");
    if (this.busy) throw new Problem("메일을 확인 중이에요.");
    if (this.resting()) throw new Problem("잠시 후 다시 확인해 주세요.");
    const attach = b.action === "attachMail";
    if (attach && b.keep !== undefined && b.keep !== "phone")
      throw new Problem("비밀번호를 보관할 곳을 확인해 주세요.");
    const link = this.link();
    if (attach === !!link)
      throw new Problem(
        attach ? "기존 메일 연결부터 해제하세요." : "먼저 메일을 연결하세요.",
      );
    // 잘못 넣은 값은 끊김이 아니다. 메일 서버나 폰에 묻기 전에 거른다.
    const search = b.query ? clean(b.query, 80) : "";
    const given =
      attach || b.password !== undefined ? appPassword(b.password) : undefined;
    const version = this.version;
    this.busy = true;
    this.lastTry = Date.now();
    try {
      const c = !link
        ? { mail: clean(b.mail, 65).toLowerCase(), password: given! }
        : await this.credentials(link, given);
      if (!/^[a-z0-9._-]{2,50}@naver[.]com$/.test(c.mail))
        throw new Problem(badCredentials);
      // 이미 알린 끊김이면 다시 확인할 것이 없다. 틀린 비밀번호를 덜 보낸다.
      const once = attach || outageTold(this.db, "mail");
      const tries = once ? 1 : outageRule.refusals;
      // 결제 메일은 정기 확인에서만, 하루에 한 번 읽는다.
      const paid = b.action === undefined && paidAsk(this.db, Date.now());
      const found = await this.fetch({ ...c, ...paid }, search, tries, sent);
      if (version !== this.version) return [];
      takePaid(this.db, found, Date.now());
      takeAnswered(this.db, found);
      const isReceived = (row: Row): row is Received => !isSent(row);
      const rows = found.filter(isReceived).slice(0, 8);
      const mine = found.filter(isSent);
      if (attach && b.keep === "phone")
        this.db.write("insert into settings values('mailPhone',?)", c.mail);
      else if (attach) this.save(c);
      const now = Date.now();
      return this.db.atomic(() => {
        let change = false;
        for (const r of rows.reverse()) {
          if (!(r.title + r.excerpt).trim()) continue;
          const text = (r.title || "(제목 없음)") + "\n" + r.excerpt;
          if (restricted.test(r.sender + " " + text)) continue;
          // 첨부 정보는 빼고 계산해야 전에 저장하거나 지운 메일과 같은 번호가 나온다.
          const { sender, title, excerpt } = r;
          const id = hash(JSON.stringify({ sender, title, excerpt }));
          if (this.db.one("SELECT 1 FROM settings WHERE k=?", "mailOmit/" + id))
            continue;
          if (
            remember(this.db, id, "mail", r.sender || "네이버 메일", text, now)
          )
            change = true;
          const { uid = "", validity = "", at = now, files = [] } = r;
          if (!files.length) continue;
          // 옮겼다 되돌린 메일은 번호만 새로 받는다. 처음 보는 번호면, 이번에 보이지 않는 옛 번호를 뺀다.
          this.db.write(
            "DELETE FROM mail_files WHERE input=? AND at=? AND ? NOT IN (SELECT validity||'/'||uid FROM mail_files) AND validity||'/'||uid NOT IN (SELECT value FROM json_each(?))",
            ...[id, at, validity + "/" + uid],
            JSON.stringify(rows.map((row) => row.validity + "/" + row.uid)),
          );
          for (const f of files)
            this.db.write(
              "INSERT OR REPLACE INTO mail_files SELECT ?,id,?,?,?,?,?,?,? FROM inputs WHERE id=?",
              // 메일 주소까지 넣어, 다른 계정으로 다시 연결하면 옛 번호가 통하지 않는다.
              hash([c.mail, validity, uid, f.part].join("/")).slice(0, 12),
              ...[at, validity, uid, f.part, f.name, f.size, f.kind],
              id,
            );
        }
        this.db.write(
          "insert or replace into settings values('mailChecked',?)",
          String(now),
        );
        this.db.write(
          "delete from settings where k in ('mailError','mailMissed')",
        );
        endOutage(this.db, "mail");
        if (change) wake(this.db);
        // 약속은 문장마다 거른다. 모델에 보내는 것이 메일이 아니라 문장이다.
        const hidden = mine
          .filter((mail) => "excerpt" in mail)
          .filter((mail) =>
            restricted.test([mail.to, mail.title, mail.excerpt].join(" ")),
          );
        settleSent(this.db, hidden, now);
        return mine.filter((mail) => !hidden.some((x) => x === mail));
      });
    } catch (e) {
      const error =
        e instanceof Problem
          ? e
          : new Problem("메일을 확인하지 못했어요. 연결 상태를 확인하세요.");
      if (version === this.version && this.status().connected)
        this.db.atomic(() => {
          this.db.write(
            "insert or replace into settings values('mailError',?)",
            error.message,
          );
          // 정기 확인만 action 없이 부른다. 직접 누른 확인은 다시 하지 않는다.
          if (error instanceof PhoneAway && b.action === undefined)
            this.db.write(
              "insert or replace into settings values('mailMissed','1')",
            );
          reportOutage(
            this.db,
            "mail",
            "네이버 메일을 확인하지 못하고 있어요. 연결 상태를 보고 다시 연결해 주세요.",
            error instanceof LoginRefused ? 0 : outageRule.patience,
          );
        });
      throw error;
    } finally {
      this.busy = false;
    }
  }
}
