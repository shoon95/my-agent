import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RpcInput, RpcOutput, RpcPath } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import {
  databaseUrls,
  listPeople,
  MAX_OPEN_PERSON_INVITES,
  runAsSystem,
  runAsTenant,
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
  /** 지우는 트랜잭션을 연 채로 `act`를 부르고, 그 앞에서 기다리는 것을 본 뒤 끝낸다. */
  async function whileRemoving(
    remove: (tx: Tx) => Promise<unknown>,
    act: () => ReturnType<typeof ask>,
  ) {
    let answer: ReturnType<typeof ask> | undefined;
    await runAsSystem("hold a removal open", () =>
      plain.$transaction(async (tx) => {
        await remove(tx);
        answer = act();
        const waiting = () => db.$queryRaw`SELECT 1 FROM pg_locks WHERE NOT granted`;
        await expect.poll(waiting).not.toEqual([]);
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
});
