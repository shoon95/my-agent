import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RpcInput, RpcOutput, RpcPath } from "@rakazo/contracts";
import { wallClock } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  databaseUrls,
  listPeople,
  MAX_OPEN_PERSON_INVITES,
  prunePersonMatches,
  runAsSystem,
  runAsTenant,
  setSpacePaused,
} from "@rakazo/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sessionCookieHeader } from "../index.js";
import { asSystem } from "../system-db.js";

type App = { request: (input: string, init?: RequestInit) => Response | Promise<Response> };
type Person = { cookie: string; userId: string; spaceId: string; email: string };

process.env.WAKEUP_DRIVER = "memory";
process.env.SANDBOX_PROVIDER = "fake";
process.env.AGENT_RUNTIME = "scripted";

const hasDb = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);
const describePeople = hasDb ? describe : describe.skip;
const hours = { days: [1, 3, 5], startMinute: 540, endMinute: 1260, timeZone: "Asia/Seoul" };
const settings = (label: string) => ({ label, hours });

describePeople("people", () => {
  const stamp = `${process.pid}-${Date.now()}`;
  const origin = "http://127.0.0.1:5173";
  let app: App;
  let plain: PrismaClient;
  let db: PrismaClient;
  let stop: () => Promise<void>;
  let dataDir = "";
  let count = 0;
  let ann: Person;
  let bea: Person;
  let cee: Person;

  const post = (url: string, body: unknown, cookie = "") =>
    app.request(url, {
      method: "POST",
      headers: { "content-type": "application/json", cookie, origin },
      body: JSON.stringify(body),
    });
  async function signUp(name: string): Promise<Person> {
    const email = `person-${count++}-${stamp}@rakazo.test`;
    const signedUp = await post("/api/auth/sign-up/email", { email, password: "password12", name });
    const cookie = sessionCookieHeader(signedUp);
    const me = (await (await post("/rpc/me", { json: {} }, cookie)).json()) as {
      json: { userId: string; spaceId: string };
    };
    return { cookie, email, userId: me.json.userId, spaceId: me.json.spaceId };
  }
  async function ask<P extends RpcPath>(who: Person, procedure: P, input?: RpcInput<P>) {
    const response = await post(`/rpc/${procedure}`, { json: input ?? {} }, who.cookie);
    return { status: response.status, text: await response.text() };
  }
  async function call<P extends RpcPath>(who: Person, procedure: P, input?: RpcInput<P>) {
    const answer = await ask(who, procedure, input);
    expect(answer.status, `${procedure}: ${answer.text}`).toBe(200);
    return (JSON.parse(answer.text) as { json: RpcOutput<P> }).json;
  }
  const list = (who: Person) => call(who, "people/list");
  const invite = async (who: Person) => (await call(who, "people/invite")).code;
  const accept = (who: Person, code: string) =>
    ask(who, "people/accept", { code, ...settings("Mine") });
  /** 모르는 초대의 답과 글자까지 같다. */
  async function expectUnknown(who: Person, code: string) {
    const unknown = await accept(who, "no-such-code");
    expect(unknown.status).toBe(404);
    expect(await accept(who, code)).toEqual(unknown);
    expect(await ask(who, "people/previewInvite", { code })).toEqual(unknown);
  }
  const onlyId = async (who: Person) => (await list(who))[0]!.id;
  /** a가 부르고 b가 받아 이어진 연결의 번호. */
  async function connect(a: Person, b: Person) {
    expect((await accept(b, await invite(a))).status).toBe(200);
    const id = await onlyId(a);
    await call(a, "people/confirm", { id, ...settings("Theirs") });
    return id;
  }

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "rakazo-people-"));
    const { createApp } = await import("@rakazo/api/app");
    const handles = await createApp({
      databaseUrl: process.env.DATABASE_URL!,
      dataDir,
      sandboxProvider: "fake",
      agentRuntime: "scripted",
      signupsEnabled: "true",
    });
    app = handles.app;
    plain = handles.prisma;
    db = asSystem(handles.prisma);
    stop = handles.stop;
  });
  beforeEach(async () => {
    [ann, bea, cee] = [await signUp("Ann"), await signUp("Bea"), await signUp("Cee")];
  });
  afterAll(async () => {
    try {
      await stop?.();
    } finally {
      if (dataDir) rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("connects two accounts once both agree, showing each only the other's account name", async () => {
    const code = await invite(ann);
    const preview = await ask(bea, "people/previewInvite", { code });
    expect(preview.text).toBe('{"json":{"name":"Ann"}}');
    expect((await accept(bea, code)).status).toBe(200);
    expect(await list(bea)).toMatchObject([{ state: "waiting", name: "Ann" }]);
    expect(await list(ann)).toMatchObject([
      { state: "needs_confirm", name: "Bea", settings: null },
    ]);
    const id = await onlyId(ann);

    // 받은 사람이 스스로 켜거나, 초대한 사람이 확인 없이 설정만 저장할 수 없다.
    expect((await ask(bea, "people/confirm", { id, ...settings("Me") })).status).toBe(404);
    expect((await ask(ann, "people/update", { id, ...settings("Me") })).status).toBe(404);
    expect(await list(bea)).toMatchObject([{ state: "waiting" }]);

    await call(ann, "people/confirm", { id, ...settings("ann-private-label") });
    await call(bea, "people/update", { id, ...settings("bea-private-label") });
    const [annList, beaList] = [await ask(ann, "people/list"), await ask(bea, "people/list")];
    expect(JSON.parse(annList.text).json).toEqual([
      {
        id,
        state: "connected",
        name: "Bea",
        settings: { ...settings("ann-private-label"), calendarReady: true },
      },
    ]);
    for (const { text } of [preview, annList, beaList]) {
      expect(text).not.toMatch(/@|email/i);
      for (const person of [ann, bea])
        for (const secret of [person.userId, person.spaceId, person.email])
          expect(text).not.toContain(secret);
    }
    expect(annList.text).not.toContain("bea-private-label");
    expect(beaList.text).not.toContain("ann-private-label");

    await db.user.update({ where: { id: bea.userId }, data: { name: "bea@home.test" } });
    expect(await list(ann)).toMatchObject([{ name: "" }]);
  });

  it("answers a used, own, blocked, deactivated and expired invite like an unknown one", async () => {
    const used = await invite(ann);
    expect(await db.personInvite.count({ where: { tokenHash: used } })).toBe(0);
    expect((await accept(bea, used)).status).toBe(200);
    await expectUnknown(cee, used);
    await expectUnknown(ann, await invite(ann));
    await call(ann, "people/end", { id: await onlyId(ann), block: true });

    const code = await invite(ann);
    await expectUnknown(bea, code);
    const inviter = { where: { id: ann.userId } };
    await db.user.update({ ...inviter, data: { deactivatedAt: new Date() } });
    await expectUnknown(cee, code);
    await db.user.update({ ...inviter, data: { deactivatedAt: null } });
    await call(cee, "people/previewInvite", { code });
    await db.personInvite.updateMany({
      where: { createdByUserId: ann.userId },
      data: { expiresAt: new Date(Date.now() - 1) },
    });
    await expectUnknown(cee, code);
    expect(await list(cee)).toEqual([]);
  });

  it("cancels the open invites of whoever ends, so a block looks like an ending", async () => {
    const kept = await invite(bea);
    for (const block of [false, true]) {
      const id = await connect(ann, bea);
      const code = await invite(ann);
      await call(ann, "people/end", { id, block });
      await expectUnknown(bea, code);
    }
    await call(cee, "people/previewInvite", { code: kept });
  });

  it("keeps names to one short readable line, and a stored odd one never hides the list", async () => {
    const id = await connect(ann, bea);
    const shown = async () => (await list(ann))[0]!;
    const save = async (label: string, days = hours.days) =>
      (await ask(ann, "people/update", { id, label, hours: { ...hours, days } })).status;
    for (const label of ["", " \n ", "\u202E", "\u200B\u2060", "a".repeat(41)])
      expect(await save(label), JSON.stringify(label)).toBe(400);
    // 길이는 다듬은 글로 센다.
    expect(await save(`\u202E Bea${"\n".repeat(50)}Kim `, [1, 1, 3])).toBe(200);
    expect((await shown()).settings).toMatchObject({ label: "Bea Kim", hours: { days: [1, 3] } });
    await db.personLinkSide.updateMany({ where: { linkId: id }, data: { label: "" } });
    await db.user.update({ where: { id: bea.userId }, data: { name: `Bea\n${"b".repeat(5000)}` } });
    expect(await shown()).toMatchObject({ name: `Bea ${"b".repeat(76)}`, settings: { label: "" } });
  });

  it("lets one of two people use an invite they open at the same moment", async () => {
    for (let round = 0; round < 5; round++) {
      const code = await invite(ann);
      const answers = await Promise.all([accept(bea, code), accept(cee, code), accept(bea, code)]);
      expect((await list(bea)).length + (await list(cee)).length).toBe(1);
      expect(answers.some(({ status }) => status === 200)).toBe(true);
      await call(ann, "people/end", { id: await onlyId(ann), block: false });
    }
  });

  it("keeps an invite unused when the two are already connected", async () => {
    const first = await invite(ann);
    const code = await invite(ann);
    // 폰은 붙여 넣은 글에서 43자인 것을 초대로 본다.
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const already = async (who: Person, sent: string) =>
      (await call(who, "people/accept", { code: sent, ...settings("Unsaved") })).already;
    expect(JSON.parse((await accept(bea, first)).text)).toEqual({
      json: { ok: true, already: null },
    });
    expect(await already(bea, code)).toBe("waiting");
    expect(await already(ann, await invite(bea))).toBe("needs_confirm");
    await call(ann, "people/confirm", { id: await onlyId(ann), ...settings("Theirs") });
    expect(await already(bea, code)).toBe("connected");
    expect(await list(bea)).toMatchObject([{ state: "connected", settings: { label: "Mine" } }]);
    expect((await accept(cee, code)).status).toBe(200);
  });

  it("caps open invites even when they are made together", async () => {
    const made = await Promise.all(
      Array.from({ length: MAX_OPEN_PERSON_INVITES + 3 }, () => ask(ann, "people/invite")),
    );
    expect(made.filter(({ status }) => status === 200)).toHaveLength(MAX_OPEN_PERSON_INVITES);
    expect(made.filter(({ status }) => status === 429)).toHaveLength(3);
    await db.personInvite.updateMany({
      where: { createdByUserId: ann.userId },
      data: { expiresAt: new Date(Date.now() - 1) },
    });
    await invite(ann);
    expect(await db.personInvite.count({ where: { createdByUserId: ann.userId } })).toBe(1);
  });

  it("tells a third account nothing, in the words a missing or ended connection gets", async () => {
    const id = await connect(ann, bea);
    const tries = (who: Person, target: string) =>
      Promise.all([
        ask(who, "people/confirm", { id: target, ...settings("X") }),
        ask(who, "people/update", { id: target, ...settings("X") }),
        ask(who, "people/end", { id: target, block: false }),
        ask(who, "people/end", { id: target, block: true }),
        ask(who, "people/unblock", { id: target }),
      ]);
    const missing = await tries(cee, "missing-connection");
    expect(new Set(missing.map(({ status, text }) => `${status} ${text}`)).size).toBe(1);
    expect(missing[0]!.status).toBe(404);
    expect(await tries(cee, id)).toEqual(missing);
    expect(await list(cee)).toEqual([]);
    expect(await list(ann)).toMatchObject([{ state: "connected" }]);

    await call(bea, "people/end", { id, block: true });
    const [blocked] = await list(bea);
    expect(await tries(ann, id)).toEqual(missing);
    expect(await tries(ann, blocked!.id)).toEqual(missing);
    expect(await list(bea)).toEqual([
      { id: blocked!.id, state: "blocked", name: "Mine", settings: null },
    ]);
  });

  it("ends at once for both, whichever of ending and confirming comes first", async () => {
    for (let round = 0; round < 6; round++) {
      expect((await accept(bea, await invite(ann))).status).toBe(200);
      const id = await onlyId(ann);
      const confirm = () => ask(ann, "people/confirm", { id, ...settings("Theirs") });
      const end = () => ask(bea, "people/end", { id, block: false });
      const [first, second] = round % 2 ? [confirm, end] : [end, confirm];
      const answers = await Promise.all([first(), second()]);
      expect(answers.map(({ status }) => status)).toContain(200);
      expect([...(await list(ann)), ...(await list(bea))]).toEqual([]);
      expect(await db.personLinkSide.count({ where: { linkId: id } })).toBe(0);
      expect((await confirm()).status).toBe(404);
    }
  });

  it("keeps a blocked person out until unblocked, without telling them", async () => {
    const id = await connect(ann, bea);
    await call(ann, "people/end", { id, block: true });
    expect(await list(bea)).toEqual([]);
    expect((await accept(bea, await invite(ann))).status).toBe(404);
    expect((await accept(ann, await invite(bea))).status).toBe(409);
    expect(
      await db.personLink.count({ where: { inviterId: { in: [ann.userId, bea.userId] } } }),
    ).toBe(0);
    await call(ann, "people/unblock", { id: await onlyId(ann) });
    await connect(bea, ann);
    expect(await list(ann)).toMatchObject([{ state: "connected", name: "Bea" }]);
  });

  type Tx = Pick<PrismaClient, "personLink" | "personBlock" | "user" | "$executeRaw">;
  /** 지우는 트랜잭션을 연 채로 `act`를 부르고, 그 앞에서 `waiters`개가 기다리는 것을 본 뒤 끝낸다. */
  async function whileRemoving<T>(
    remove: (tx: Tx) => Promise<unknown>,
    act: () => Promise<T>,
    waiters = 1,
  ) {
    let answer: Promise<T> | undefined;
    await runAsSystem("hold a removal open", () =>
      plain.$transaction(async (tx) => {
        await remove(tx);
        answer = act();
        const waiting = () => db.$queryRaw<[]>`SELECT 1 FROM pg_locks WHERE NOT granted`;
        await expect.poll(async () => (await waiting()).length).toBeGreaterThanOrEqual(waiters);
      }),
    );
    return answer!;
  }
  const block = (id: string) => async (tx: Tx) => {
    await tx.personLink.delete({ where: { id } });
    await tx.personBlock.create({
      data: { userId: ann.userId, blockedUserId: bea.userId, label: "Bea" },
    });
  };

  it("lets nothing through that was waiting while the connection ended or was blocked", async () => {
    expect((await accept(bea, await invite(ann))).status).toBe(200);
    const pending = await onlyId(ann);
    const confirm = () => ask(ann, "people/confirm", { id: pending, ...settings("Theirs") });
    const end = (tx: Tx) => tx.personLink.delete({ where: { id: pending } });
    expect((await whileRemoving(end, confirm)).status).toBe(404);
    expect(await list(ann)).toEqual([]);

    const id = await connect(ann, bea);
    const code = await invite(ann);
    expect((await whileRemoving(block(id), () => accept(bea, code))).status).toBe(404);
    expect(await list(bea)).toEqual([]);
  });

  it("lists a person once when they are blocked while the list is being read", async () => {
    const id = await connect(ann, bea);
    // 목록은 연결을 읽은 뒤 이 잠금에 걸리고, 차단이 끝난 뒤에 차단을 읽는다.
    const hold = (tx: Tx) => tx.$executeRaw`LOCK TABLE person_blocks`.then(() => block(id)(tx));
    const { text } = await whileRemoving(hold, () => ask(ann, "people/list"));
    expect(JSON.parse(text).json).toMatchObject([{ state: "blocked", name: "Bea" }]);
  });

  it("answers like an unknown invite when the inviter's account is deleted meanwhile", async () => {
    const code = await invite(ann);
    const remove = (tx: Tx) => tx.user.delete({ where: { id: ann.userId } });
    const answer = await whileRemoving(remove, () => accept(bea, code));
    expect(answer).toEqual(await accept(bea, "no-such-code"));
    expect(await list(bea)).toEqual([]);
  });

  it("pauses a side whose Space stops being theirs alone, and refuses a shared one", async () => {
    await connect(ann, bea);
    const ready = async (who: Person) =>
      (await runAsTenant(who, () => listPeople(plain, who.userId)))[0]!.settings!.calendarReady;
    const own = { where: { id: ann.spaceId } };
    await db.space.update({ ...own, data: { deletingAt: new Date() } });
    expect(await ready(ann)).toBe(false);
    const { organizationId } = await db.space.update({ ...own, data: { deletingAt: null } });
    const member = {
      id: `person-${stamp}`,
      userId: cee.userId,
      organizationId,
      role: "member",
      createdAt: new Date(),
    };
    await db.member.create({ data: member });
    await db.spaceMember.deleteMany({ where: { spaceId: ann.spaceId, userId: cee.userId } });
    expect(await ready(ann)).toBe(true);
    await db.spaceMember.create({ data: { ...member, spaceId: ann.spaceId } });
    expect(await ready(ann)).toBe(false);
    // 상대에게는 멈춘 사실이 보이지 않는다.
    expect(await ready(bea)).toBe(true);
    const id = await onlyId(ann);
    expect((await ask(ann, "people/update", { id, ...settings("X") })).status).toBe(403);
    expect((await accept(ann, await invite(cee))).status).toBe(403);
    expect(await list(cee)).toEqual([]);

    // 아무도 남지 않은 공간도 본인의 것이 아니다.
    await db.spaceMember.deleteMany({ where: { spaceId: ann.spaceId } });
    expect(await ready(ann)).toBe(false);
  });

  // 관리자 로그인에는 행 수준 권한이 걸리지 않는다. 그때는 다른 시험들이 코드 쪽 거르기를 본다.
  const restricted = databaseUrls(process.env).separate;
  it.runIf(restricted)(
    "hides the other side from a person's own database scope, and takes no writes from it",
    async () => {
      const id = await connect(ann, bea);
      const sides = () => plain.personLinkSide.findMany({ where: { linkId: id } });
      expect((await runAsTenant(bea, sides)).map(({ userId }) => userId)).toEqual([bea.userId]);
      const links = () => plain.personLink.count({ where: { id } });
      expect(await runAsTenant(bea, links)).toBe(1);
      expect(await runAsTenant(cee, links)).toBe(0);
      await invite(ann);
      expect(await runAsTenant(ann, () => plain.personInvite.count())).toBe(0);
      await db.personBlock.create({
        data: { userId: cee.userId, blockedUserId: ann.userId, label: "Ann" },
      });
      expect(await runAsTenant(ann, () => plain.personBlock.count())).toBe(0);
      expect(await runAsTenant(cee, () => plain.personBlock.count())).toBe(1);
      const { count: changed } = await runAsTenant(bea, () =>
        plain.personLink.updateMany({ where: { id }, data: { inviterId: bea.userId } }),
      );
      expect(changed).toBe(0);
    },
  );

  it("forgets both sides when either account is deleted", async () => {
    await connect(ann, bea);
    await connect(cee, ann);
    await call(ann, "people/end", { id: (await list(cee))[0]!.id, block: true });
    await invite(bea);
    await db.user.delete({ where: { id: bea.userId } });
    expect(await list(ann)).toMatchObject([{ state: "blocked" }]);
    expect(await db.personInvite.count({ where: { createdByUserId: bea.userId } })).toBe(0);
    await db.user.delete({ where: { id: cee.userId } });
    expect(await list(ann)).toEqual([]);
  });

  describe("asking for a shared time", () => {
    const DAY = 24 * 60 * 60 * 1000;
    /** 서울에서 오늘부터 `ahead`일 뒤. */
    const day = (ahead: number) =>
      wallClock(new Date(Date.now() + ahead * DAY), "Asia/Seoul").slice(0, 10);
    let id: string;

    const calendarOn = (who: Person, labs = ["calendar"]) =>
      db.user.update({ where: { id: who.userId }, data: { labs } });
    /** 두 사람 모두 날마다 서울 9시부터 `endMinute`까지 보인다. */
    async function openHours(linkId: string, endMinute = 1260) {
      const data = { days: [0, 1, 2, 3, 4, 5, 6], startMinute: 540, endMinute };
      await db.personLinkSide.updateMany({ where: { linkId }, data });
    }
    const request = (who = ann, more = {}) =>
      ask(who, "people/requestMatch", { id, fromDay: day(2), days: 3, minutes: 60, ...more });
    async function send(more = {}) {
      const answer = await request(ann, more);
      expect(answer).toEqual({ status: 200, text: '{"json":{"ok":true}}' });
      return (await call(ann, "people/matches")).find(({ mine }) => mine)!.id;
    }
    const open = (match: string, round: 1 | 2 = 1) =>
      call(bea, "people/matchTimes", { id: match, round });
    const offer = (match: string, times: string[]) =>
      ask(bea, "people/offerMatch", { id: match, times });
    const confirm = (match: string, time: string, who = ann) =>
      ask(who, "people/confirmMatch", { id: match, time });
    const stop = (who: Person, match: string) => ask(who, "people/endMatch", { id: match });
    const seenBy = (who: Person) => ask(who, "people/matches");
    const block = (who: Person, from: string, to: string) =>
      call(who, "calendar/createEntry", {
        title: "Private title",
        startsAt: `${from}:00+09:00`,
        endsAt: `${to}:00+09:00`,
      });
    const codeOf = ({ text }: { text: string }) => JSON.parse(text).json.code;
    /** 앞으로 한 달 동안 그 사람의 달력 화면에 나오는 것. */
    const calendarOf = (who: Person) =>
      call(who, "calendar/range", {
        from: new Date(Date.now() - DAY).toISOString(),
        to: new Date(Date.now() + 31 * DAY).toISOString(),
      });
    /** 하루 상한이 다음 확인을 막지 않게 한다. */
    const forget = () => db.personMatch.deleteMany({ where: { requesterId: ann.userId } });

    beforeEach(async () => {
      await calendarOn(ann);
      await calendarOn(bea);
      id = await connect(ann, bea);
      await openHours(id);
    });

    it("shows shared times to the one asked, and only the chosen one to the one who asked", async () => {
      await openHours(id, 720);
      await block(ann, `${day(2)}T00:00`, `${day(3)}T10:30`);
      await block(bea, `${day(3)}T11:30`, `${day(5)}T00:00`);
      const match = await send();
      const asked = {
        id: match,
        connectionId: id,
        fromDay: day(2),
        days: 3,
        minutes: 60,
        expiresAt: expect.any(String),
        state: "waiting",
        times: [],
      };
      const [sent] = await call(ann, "people/matches");
      expect(sent).toEqual({ ...asked, mine: true });
      const left = Date.parse(sent!.expiresAt) - Date.now();
      expect(left > 2 * DAY - 60_000 && left <= 2 * DAY).toBe(true);
      expect(await call(bea, "people/matches")).toEqual([{ ...asked, mine: false }]);

      const slot = new Date(`${day(3)}T10:30+09:00`).toISOString();
      expect(await open(match)).toEqual({ round: 1, times: [slot] });
      const before = await seenBy(ann);
      expect(before.text).not.toContain(slot);
      expect((await offer(match, [new Date(Date.parse(slot) + 1).toISOString()])).status).toBe(400);
      expect(await seenBy(ann)).toEqual(before);
      expect((await offer(match, [slot, slot])).status).toBe(200);
      expect(codeOf(await request())).toBe("MATCH_ALREADY_SENT");
      for (const who of [ann, bea]) {
        const { text } = await seenBy(who);
        expect(JSON.parse(text).json).toMatchObject([{ state: "offered", times: [slot] }]);
        expect(text).not.toMatch(/title|slots|round|declined/i);
        for (const secret of [ann.userId, bea.userId, ann.spaceId, bea.spaceId])
          expect(text).not.toContain(secret);
      }
      // 고른 것을 거두면 시각도 사라진다.
      expect((await stop(bea, match)).status).toBe(200);
      expect(await call(ann, "people/matches")).toEqual([
        { ...asked, mine: true, state: "closed" },
      ]);
      expect(await call(bea, "people/matches")).toEqual([]);
      // 60분 빈틈에는 더 긴 약속이 들어가지 않는다.
      expect(await open(await send({ minutes: 90 }))).toEqual({ round: 1, times: [] });
    });

    it("looks the same to the one who asked, whatever keeps an answer away", async () => {
      const match = await send();
      const waiting = await seenBy(ann);
      const again = await request();
      expect(codeOf(again)).toBe("MATCH_ALREADY_SENT");
      const same = async () => {
        expect(await seenBy(ann)).toEqual(waiting);
        expect(await request()).toEqual(again);
      };
      expect((await open(match)).times).toHaveLength(3);
      await same();
      await db.user.update({ where: { id: bea.userId }, data: { deactivatedAt: new Date() } });
      await same();
      await db.user.update({ where: { id: bea.userId }, data: { deactivatedAt: null } });
      expect((await stop(bea, match)).status).toBe(200);
      const declined = await db.personMatch.findUnique({ where: { id: match } });
      expect(declined).toMatchObject({ status: "declined", slots: [] });
      await same();
      // 거절한 요청은 받은 사람에게 더 열리지 않는다.
      expect(await call(bea, "people/matches")).toEqual([]);
      expect((await ask(bea, "people/matchTimes", { id: match, round: 2 })).status).toBe(404);
      const cancelled = await stop(ann, match);
      expect(cancelled).toEqual({ status: 200, text: '{"json":{"ok":true}}' });
      expect(await call(ann, "people/matches")).toEqual([]);

      await forget();
      await block(bea, `${day(0)}T00:00`, `${day(20)}T00:00`);
      const none = await send();
      const unseen = await seenBy(ann);
      expect(await open(none)).toEqual({ round: 1, times: [] });
      expect(await seenBy(ann)).toEqual(unseen);
      const shape = (text: string, from: string) =>
        text.replace(from, "id").replace(/"expiresAt":"[^"]+"/, "");
      expect(shape(unseen.text, none)).toBe(shape(waiting.text, match));
      expect(await stop(ann, none)).toEqual(cancelled);
    });

    it("draws twice at most, never again for a reload or a changed calendar", async () => {
      const match = await send();
      const first = await open(match);
      expect(first).toEqual({ round: 1, times: [...first.times].sort() });
      await block(bea, `${day(0)}T00:00`, `${day(20)}T00:00`);
      expect(await open(match)).toEqual(first);
      // 하나도 없는 것도 한 번으로 센다.
      expect(await open(match, 2)).toEqual({ round: 2, times: first.times });
      const [entry] = await call(bea, "calendar/range", {
        from: new Date().toISOString(),
        to: new Date(Date.now() + 5 * DAY).toISOString(),
      });
      await call(bea, "calendar/deleteEntry", { recordId: entry!.recordId! });
      expect(await open(match, 2)).toEqual({ round: 2, times: first.times });
      const input = { id: match, round: 3 as 2 };
      expect((await ask(bea, "people/matchTimes", input)).status).toBe(400);

      await forget();
      const next = await send();
      // 앞 회차를 건너뛰어도 한 번에 하나씩만 뽑는다.
      const one = await open(next, 2);
      expect(one).toMatchObject({ round: 1, times: { length: 3 } });
      const both = await open(next, 2);
      expect(new Set(both.times).size).toBe(6);
      expect(both.times).toEqual(expect.arrayContaining(one.times));
      expect(both.times).toEqual([...both.times].sort());
      // 날마다 가장 이른 것만 주지 않는다(서울 9시와 10시).
      expect(both.times.every((time) => new Date(time).getUTCHours() < 2)).toBe(false);
    });

    it("gives two windows opened at the same moment the same times", async () => {
      const match = await send();
      for (const round of [1, 2] as const) {
        const [a, b] = await whileRemoving(
          (tx) => tx.personLink.update({ where: { id }, data: { status: "active" } }),
          () => Promise.all([open(match, round), open(match, round)]),
          2,
        );
        expect(a).toEqual(b);
        expect(a).toMatchObject({ round, times: { length: 3 * round } });
        expect(await open(match, round)).toEqual(a);
      }
    });

    it("tells each person only what is wrong with their own calendar", async () => {
      const useSpace = (spaceId: string) =>
        db.personLinkSide.updateMany({ where: { userId: ann.userId }, data: { spaceId } });
      await calendarOn(ann, []);
      expect(codeOf(await request())).toBe("MATCH_CALENDAR_OFF");
      await calendarOn(ann);
      await useSpace(bea.spaceId);
      expect(codeOf(await request())).toBe("MATCH_SHARED_SPACE");
      await useSpace(ann.spaceId);
      expect(await call(ann, "people/matches")).toEqual([]);

      // 받은 사람 자신의 문제는 알리고, 뽑은 것으로 세지 않는다.
      const match = await send();
      await calendarOn(bea, []);
      const refused = await ask(bea, "people/matchTimes", { id: match, round: 1 });
      expect(codeOf(refused)).toBe("MATCH_CALENDAR_OFF");
      await calendarOn(bea);
      // 보낸 뒤에 달라진 상대의 사정은 함께 비는 시간이 없는 것과 같다.
      await calendarOn(ann, []);
      expect(await open(match)).toEqual({ round: 1, times: [] });
      await calendarOn(ann);

      await forget();
      const later = await send();
      const startsAt = `${day(2)}T00:00:00+09:00`;
      const title = "Private title";
      const { collectionId } = await call(ann, "calendar/createEntry", { title, startsAt });
      const row = { spaceId: ann.spaceId, collectionId: collectionId!, values: {}, startsAt };
      await db.collectionRecord.createMany({ data: Array(500).fill(row) });
      expect(await open(later)).toEqual({ round: 1, times: [] });
      await forget();
      expect(codeOf(await request())).toBe("MATCH_TOO_MANY_ENTRIES");
    });

    it("takes only real days within reach, without repeating who asked", async () => {
      const bad = [
        { fromDay: day(-1) },
        { fromDay: day(30), days: 2 },
        { fromDay: "2027-02-30" },
        { fromDay: "9999-12-31" },
        { fromDay: "+275760-09-13" },
        { fromDay: "tomorrow" },
        { days: 0 },
        { days: 15 },
        { days: 1.5 },
        { minutes: 45 },
      ];
      for (const more of bad) {
        const { status, text } = await request(ann, more);
        expect(status, JSON.stringify(more)).toBe(400);
        for (const secret of [ann.userId, bea.userId, ann.spaceId, bea.spaceId])
          expect(text).not.toContain(secret);
      }
      await send({ fromDay: day(30), days: 1 });
      await forget();
      // 부탁한 날이 다 지나면 48시간을 채우지 않고 끝난다.
      await send({ fromDay: day(0), days: 1 });
      const [today] = await call(ann, "people/matches");
      expect(today!.expiresAt).toBe(new Date(`${day(1)}T00:00+09:00`).toISOString());
    });

    it("limits how often one person asks, even after a new connection", async () => {
      const together = await Promise.all([request(), request(), request()]);
      expect(together.map(({ status }) => status).sort()).toEqual([200, 409, 409]);
      const [mine] = await call(ann, "people/matches");
      expect(codeOf(await request(bea))).toBe("MATCH_ALREADY_RECEIVED");
      expect((await stop(bea, mine!.id)).status).toBe(200);
      expect((await request(bea)).status).toBe(200);

      expect((await stop(ann, mine!.id)).status).toBe(200);
      const [theirs] = await call(ann, "people/matches");
      expect((await stop(ann, theirs!.id)).status).toBe(200);
      await stop(ann, await send());
      expect(codeOf(await request())).toBe("MATCH_DAILY_LIMIT");
      await call(ann, "people/end", { id, block: true });
      await call(ann, "people/unblock", { id: await onlyId(ann) });
      id = await connect(bea, ann);
      await openHours(id);
      expect(codeOf(await request())).toBe("MATCH_DAILY_LIMIT");

      const now = Date.now();
      const old = { fromDay: day(0), days: 1, minutes: 60, expiresAt: new Date(now) };
      // 한 사람 상한에 먼저 걸리지 않게 다른 번호로 채운다.
      const toOther = { ...old, requesterId: ann.userId, recipientId: ann.userId };
      await forget();
      await db.personMatch.createMany({
        data: [
          ...Array(5).fill({ ...toOther, sentAt: new Date(now - DAY - 1000) }),
          ...Array(4).fill({ ...toOther, sentAt: new Date(now - DAY + 60_000) }),
          { ...toOther, sentAt: new Date(now - 8 * DAY) },
        ],
      });
      const other = await connect(cee, ann);
      // 서로 다른 두 사람에게 동시에 보내도 계정 전체의 다섯 번을 넘지 않는다.
      const [first, second] = await whileRemoving(
        (tx) => tx.personLink.updateMany({ data: { status: "active" } }),
        () => Promise.all([request(), request(ann, { id: other })]),
        2,
      );
      expect([first.status, second.status].sort()).toEqual([200, 429]);
      const kept = () => db.personMatch.count({ where: { requesterId: ann.userId } });
      expect(await kept()).toBe(11);
      // 만료된 시각을 비우고 오래된 것을 지워도 하루 상한은 풀리지 않는다.
      await prunePersonMatches(plain, new Date());
      expect(await kept()).toBe(10);
      const refused = first.status === 200 ? other : id;
      expect(codeOf(await request(ann, { id: refused }))).toBe("MATCH_DAILY_LIMIT");
    });

    it("ends with the connection, and answers strangers as if nothing were there", async () => {
      const tries = (who: Person, match: string, link: string) =>
        Promise.all([
          ask(who, "people/requestMatch", { id: link, fromDay: day(2), days: 1, minutes: 60 }),
          ask(who, "people/matchTimes", { id: match, round: 1 }),
          ask(who, "people/offerMatch", { id: match, times: [new Date().toISOString()] }),
          stop(who, match),
          confirm(match, new Date().toISOString(), who),
        ]);
      await calendarOn(cee);
      const missing = await tries(cee, "missing", "missing");
      expect(new Set(missing.map(({ status, text }) => `${status} ${text}`)).size).toBe(1);
      expect(missing[0]!.status).toBe(404);
      const match = await send();
      expect(await tries(cee, match, id)).toEqual(missing);
      // 보낸 사람은 후보를 부르거나 고를 수 없다.
      expect((await tries(ann, match, "missing")).slice(0, 3)).toEqual(missing.slice(0, 3));
      await stop(ann, match);

      const last = await send();
      const { times } = await open(last);
      expect((await offer(last, times)).status).toBe(200);
      // 받은 사람과 셋째 계정은 고른 시각을 알아도 잡지 못한다.
      for (const who of [bea, cee]) expect(await confirm(last, times[0]!, who)).toEqual(missing[4]);
      await call(bea, "people/end", { id, block: true });
      expect(await confirm(last, times[0]!)).toEqual(missing[4]);
      for (const who of [ann, bea]) {
        expect(await call(who, "people/matches")).toEqual([]);
        expect(await tries(who, last, id)).toEqual(missing);
      }
      const kept = await db.personMatch.findUnique({ where: { id: last } });
      expect(kept).toMatchObject({ linkId: null, slots: [], offered: [] });
    });

    it("lets a cancellation and the deadline win over a late answer", async () => {
      for (let round = 0; round < 4; round++) {
        await forget();
        const match = await send();
        const { times } = await open(match);
        const both = [() => offer(match, times), () => stop(ann, match)];
        const answers = await Promise.all((round % 2 ? both : both.reverse()).map((act) => act()));
        expect(answers.map(({ status }) => status)).toContain(200);
        expect((await stop(bea, match)).status).toBe(404);
        for (const who of [ann, bea]) expect(await call(who, "people/matches")).toEqual([]);
      }
      await forget();
      const late = await send();
      const { times } = await open(late);
      const expire = (expiresAt = new Date()) =>
        db.personMatch.update({ where: { id: late }, data: { expiresAt } });
      await expire();
      expect((await offer(late, times)).status).toBe(404);
      expect(await call(ann, "people/matches")).toMatchObject([{ state: "closed", times: [] }]);
      // 고른 뒤에 만료돼도 그 시각은 보낸 사람에게 더 보이지 않는다.
      await expire(new Date(Date.now() + DAY));
      expect((await offer(late, times)).status).toBe(200);
      expect(await call(ann, "people/matches")).toMatchObject([{ state: "offered", times }]);
      await expire();
      expect(codeOf(await confirm(late, times[0]!))).toBe("MATCH_TIME_GONE");
      expect(await call(ann, "people/matches")).toMatchObject([{ state: "closed", times: [] }]);
      expect(await call(bea, "people/matches")).toEqual([]);
      expect((await request()).status).toBe(200);
      await stop(ann, late);
      expect(await call(ann, "people/matches")).toMatchObject([{ state: "waiting" }]);
    });

    it("puts one entry in each calendar, under the name its owner chose", async () => {
      await block(ann, `${day(2)}T09:00`, `${day(2)}T10:00`);
      await block(bea, `${day(2)}T10:00`, `${day(2)}T11:00`);
      const match = await send();
      const { times } = await open(match);
      expect((await offer(match, times)).status).toBe(200);
      const ok = { status: 200, text: '{"json":{"ok":true}}' };
      const time = times[1]!;
      const endsAt = new Date(Date.parse(time) + 60 * 60_000).toISOString();
      // 두 창에서 동시에 눌러도 한 번만 생긴다.
      const both = await whileRemoving(
        (tx) => tx.personLink.update({ where: { id }, data: { status: "active" } }),
        () => Promise.all([confirm(match, time), confirm(match, time)]),
        2,
      );
      expect(both).toEqual([ok, ok]);
      expect(await confirm(match, time)).toEqual(ok);

      const secrets = [ann.userId, bea.userId, ann.spaceId, bea.spaceId, ann.email, bea.email];
      for (const [who, other, title] of [
        [ann, bea, "Theirs"],
        [bea, ann, "Mine"],
      ] as const) {
        const entries = await calendarOf(who);
        const added = entries.filter((entry) => entry.title !== "Private title");
        expect(added).toMatchObject([{ title, startsAt: time, endsAt, status: "planned" }]);
        expect(entries).toHaveLength(2);
        const text = JSON.stringify(added);
        const name = title === "Mine" ? "Theirs" : "Mine";
        for (const secret of [name, other.userId, other.spaceId, other.email, match, id])
          expect(text).not.toContain(secret);
        const { text: seen } = await seenBy(who);
        expect(JSON.parse(seen).json).toMatchObject([
          { id: match, mine: who === ann, state: "booked", times: [time], expiresAt: endsAt },
        ]);
        for (const secret of [...secrets, "title", "Mine", "Theirs"])
          expect(seen).not.toContain(secret);
        // 잡은 뒤에는 거두거나 취소할 것이 없다.
        expect(await stop(who, match)).toEqual(await stop(who, "missing"));
      }
      expect(await db.collectionRecord.count({ where: { spaceId: cee.spaceId } })).toBe(0);
      expect(codeOf(await confirm(match, times[0]!))).toBe("MATCH_TIME_GONE");

      // 약속이 끝날 때까지는 7일이 지나도 보이고, 끝나면 두 목록에서 모두 사라진다.
      await db.personMatch.update({
        where: { id: match },
        data: { sentAt: new Date(Date.now() - 20 * DAY) },
      });
      for (const who of [ann, bea])
        expect(await call(who, "people/matches")).toMatchObject([{ state: "booked" }]);
      const expiresAt = new Date();
      await db.personMatch.update({ where: { id: match }, data: { expiresAt } });
      for (const who of [ann, bea]) expect(await call(who, "people/matches")).toEqual([]);

      // 바로 다시 부탁할 수 있고, 끊으면 남은 약속이 목록에서만 사라지고 일정은 각자의 달력에 남는다.
      await stop(ann, await send());
      await db.personMatch.update({ where: { id: match }, data: { expiresAt: endsAt } });
      await call(bea, "people/end", { id, block: true });
      for (const who of [ann, bea]) {
        expect(await call(who, "people/matches")).toEqual([]);
        expect(await calendarOf(who)).toHaveLength(2);
      }
    });

    it("says a time is gone in the same words, whoever's calendar keeps it from working", async () => {
      const match = await send();
      const { times } = await open(match);
      const [time, other] = times as [string, string];
      const unanswered = await confirm(match, time);
      expect(codeOf(unanswered)).toBe("MATCH_TIME_GONE");
      expect((await offer(match, [time])).status).toBe(200);
      const offered = await seenBy(ann);
      const refused = async (as = unanswered) => {
        expect(await confirm(match, time)).toEqual(as);
        expect(await seenBy(ann)).toEqual(offered);
      };
      const bookAt = async (who: Person, from: string) => {
        const { recordId } = await call(who, "calendar/createEntry", {
          title: "Private title",
          startsAt: from,
        });
        return () => call(who, "calendar/deleteEntry", { recordId: recordId! });
      };
      for (const who of [ann, bea]) {
        const remove = await bookAt(who, time);
        await refused();
        await remove();
      }
      const hoursOf = (who: Person, data: object) =>
        db.personLinkSide.updateMany({ where: { userId: who.userId }, data });
      await hoursOf(bea, { days: [] });
      await refused();
      await hoursOf(bea, { days: [0, 1, 2, 3, 4, 5, 6] });
      await calendarOn(bea, []);
      await refused();
      await calendarOn(bea);
      await hoursOf(bea, { spaceId: cee.spaceId });
      await refused();
      await hoursOf(bea, { spaceId: bea.spaceId });
      await setSpacePaused(db, bea.spaceId, true);
      await refused();
      await setSpacePaused(db, bea.spaceId, false);
      const turnOff = (deactivatedAt: Date | null) =>
        db.user.update({ where: { id: bea.userId }, data: { deactivatedAt } });
      await turnOff(new Date());
      await refused();
      await turnOff(null);

      // 자기 달력의 사정은 자기에게만 알린다.
      await calendarOn(ann, []);
      expect(codeOf(await confirm(match, time))).toBe("MATCH_CALENDAR_OFF");
      await calendarOn(ann);
      await hoursOf(ann, { spaceId: bea.spaceId });
      expect(codeOf(await confirm(match, time))).toBe("MATCH_SHARED_SPACE");
      await hoursOf(ann, { spaceId: ann.spaceId });

      // 마지막에 고른 것만 된다.
      expect((await offer(match, [other])).status).toBe(200);
      expect(await confirm(match, time)).toEqual(unanswered);
      for (const who of [ann, bea]) expect(await calendarOf(who)).toEqual([]);
      expect((await confirm(match, other)).status).toBe(200);
      for (const who of [ann, bea]) expect(await calendarOf(who)).toHaveLength(1);
    });

    it.runIf(restricted)("hides a request from its sender's own database scope", async () => {
      const match = await send();
      const read = (who: Person) =>
        runAsTenant(who, () => plain.personMatch.count({ where: { id: match } }));
      expect([await read(ann), await read(bea), await read(cee)]).toEqual([0, 1, 0]);
      const { count: changed } = await runAsTenant(bea, () =>
        plain.personMatch.updateMany({ where: { id: match }, data: { round: 0 } }),
      );
      expect(changed).toBe(0);
      await db.user.delete({ where: { id: ann.userId } });
      expect(await db.personMatch.count({ where: { id: match } })).toBe(0);
    });
  });
});
