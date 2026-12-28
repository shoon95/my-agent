import assert from "node:assert/strict";
import test from "node:test";
import { openMailBrowser, naverRequest } from "../src/mail-browser";
import {
  mailBrowserInstructions,
  originalMailInstructions,
  previousNaverInstructions,
} from "../src/mail-browser.prompt";

export function fixture(userId: string) {
  const bot = {
    id: "bot-stub",
    threadId: "private-chat",
    ownerId: userId,
    spaceId: "space-stub",
    instructions: mailBrowserInstructions,
    computerMode: "dedicated",
    spawnKey: "personal:naver:" + userId,
  };
  const space = {
    canManage: true,
    members: [{ userId, role: "owner" }],
    openInvites: 0,
  };
  const access = {
    botId: bot.id,
    access: "space",
    updatedAt: "stamp",
    owners: [{ userId, isSpaceOwner: true, isBotOwner: true }],
    members: [] as unknown[],
    canRestrictReason: null,
  };
  const machine = {
    botId: bot.id,
    mode: "dedicated",
    kind: "docker",
    controlHolder: "none",
    state: "running",
    shared: false,
    controlLeaseId: undefined as string | undefined,
    controlBotId: null as string | null,
  };
  const screen = { url: "/novnc/session/control/1.test/vnc.html" };
  const calls: Array<{ method: string; data: Record<string, unknown> }> = [];
  const bots: (typeof bot)[] = [];
  const core = async (method: string, data: Record<string, unknown> = {}) => {
    calls.push({ method, data });
    switch (method) {
      case "spaces/list":
        return { current: { id: bot.spaceId } };
      case "spaces/members/list":
        return space;
      case "bots/list":
        return bots.map((row) => ({ ...row, instructions: "" }));
      case "bots/get":
        assert.equal(data.botId, bot.id);
        return bot;
      case "bots/update":
        assert.equal(data.expectedInstructions, bot.instructions);
        bot.instructions = String(data.instructions);
        return bot;
      case "bots/create":
        bots.push(bot);
        return bot;
      case "bots/getAccess":
        return access;
      case "bots/setAccess":
        access.access = String(data.access);
        return access;
      case "threads/send":
        return { taskId: "task", runId: "run" };
      case "computer/status":
        return machine;
      case "computer/takeover":
        machine.controlHolder = "user";
        machine.controlBotId = bot.id;
        machine.controlLeaseId = "lease-one";
        return { leaseId: machine.controlLeaseId };
      case "computer/heartbeat":
        assert.equal(data.controlLeaseId, machine.controlLeaseId);
        assert.equal(machine.controlHolder, "user");
        return { ok: true };
      case "computer/screenUrl":
        return screen;
      case "computer/input":
        return { ok: true };
      case "computer/stop":
      case "computer/release":
        machine.controlHolder = "none";
        return { ok: true };
      default:
        throw Error(method);
    }
  };
  return {
    bot,
    bots,
    access,
    space,
    machine,
    screen,
    calls,
    core,
    launch: (mobile = true) => openMailBrowser(userId, core, mobile),
  };
}
test("previous mail-only profiles are kept without expanding their scope", async () => {
  const f = fixture("previous");
  f.bot.instructions = originalMailInstructions;
  f.bots.push(f.bot);
  await f.launch();
  assert.equal(f.bot.instructions, originalMailInstructions);
  assert.equal(
    f.calls.some(
      (x) => x.method === "bots/create" || x.method === "bots/update",
    ),
    false,
  );
});
test("앱 비밀번호를 직접 만들라던 비서는 새 지침으로 바꾸고, 바꾸지 못해도 연다", async () => {
  for (const [i, old] of previousNaverInstructions.entries()) {
    const f = fixture("manual" + i);
    f.bot.instructions = old;
    f.bots.push(f.bot);
    await f.launch();
    assert.equal(f.bot.instructions, mailBrowserInstructions);
  }
  assert.doesNotMatch(
    mailBrowserInstructions,
    /사용자가 직접 입력|사람이 직접/,
  );
  const f = fixture("changed");
  f.bot.instructions = previousNaverInstructions[0];
  f.bots.push(f.bot);
  const { core } = f;
  const failing = async (method: string, data?: Record<string, unknown>) => {
    if (method === "bots/update") throw Error("conflict");
    return core(method, data);
  };
  const session = await openMailBrowser("changed", failing, true);
  assert.ok("leaseId" in session);
});
test("mail launch restricts access first, opens the official sign-in, reuses only its own computer", async () => {
  const f = fixture("first");
  const session = await f.launch();
  assert.deepEqual(session, {
    spaceId: f.bot.spaceId,
    leaseId: "lease-one",
    botId: f.bot.id,
  });
  assert.deepEqual(
    f.calls.find((x) => x.method === "computer/takeover")?.data,
    { botId: f.bot.id, existingLease: "reject" },
  );
  assert.equal(f.access.access, "selected");
  assert.equal(
    f.calls.find((x) => x.method === "bots/create")?.data.computerMode,
    "dedicated",
  );
  await f.core("computer/release", { botId: f.bot.id, leaseId: "lease-one" });
  const web = await f.launch(false);
  assert.ok("screen" in web);
  assert.equal(web.screen, f.screen.url);
  assert.equal(f.bots.length, 1);
  const typed = f.calls
    .filter((x) => x.method === "computer/input")
    .map((x) => x.data.payload);
  const keys = (key: string) => ({ key, sensitive: true });
  assert.deepEqual(typed, [
    keys("ctrl+l"),
    {
      text: "https://nid.naver.com/nidlogin.login?url=https%3A%2F%2Fmail.naver.com%2F",
      sensitive: true,
    },
    keys("Return"),
    keys("ctrl+l"),
    { text: "https://mail.naver.com/", sensitive: true },
    keys("Return"),
  ]);
});
test("mail launch refuses invitations, teams, other owners, non-private access and occupied computers", async () => {
  for (const change of [
    (f: ReturnType<typeof fixture>) => {
      f.space.openInvites = 1;
    },
    (f) => {
      f.space.members.push({ userId: "else", role: "member" });
    },
    (f) => {
      f.bot.ownerId = "else";
    },
    (f) => {
      f.bot.computerMode = "team";
    },
    (f) => {
      f.bot.instructions = "";
    },
    (f) => {
      f.access.members.push({ userId: "else" });
    },
    (f) => {
      f.machine.mode = "team";
    },
    (f) => {
      f.machine.controlHolder = "user";
    },
    (f) => {
      f.machine.shared = true;
    },
  ] as ((f: ReturnType<typeof fixture>) => void)[]) {
    const f = fixture("second");
    change(f);
    await assert.rejects(() => f.launch());
    assert.ok(
      !f.calls.some(
        (x) =>
          x.method.startsWith("computer/") && x.method !== "computer/status",
      ),
    );
  }
});
test("mail launch serializes requests and releases a failed navigation without a bot handoff", async () => {
  const f = fixture("third");
  const first = f.launch();
  await assert.rejects(() => f.launch(), /이미/);
  await first;
  await f.core("computer/release", {});
  f.screen.url = "/novnc/session/view/1.test/vnc.html";
  await assert.rejects(() => f.launch());
  assert.deepEqual(f.calls.at(-1), {
    method: "computer/release",
    data: { botId: f.bot.id, leaseId: "lease-one" },
  });
  f.screen.url = "/novnc/session/control/1.test/vnc.html";
  await assert.rejects(() =>
    openMailBrowser(
      "third",
      (method, args) =>
        method === "computer/input"
          ? Promise.reject(Error("transport"))
          : f.core(method, args),
      true,
    ),
  );
  assert.equal(f.calls.at(-1)?.method, "computer/release");
});

import { once } from "node:events";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { createServer, request } from "node:http";
import { bindRakazo } from "../src/rakazo";

test("mobile and web mail launches authenticate separately, pin their own space and ignore supplied URLs", async (t) => {
  const directory = mkdtempSync("/tmp/mail-launch-");
  const owner = directory + "/owner";
  writeFileSync(owner, "mail-user");
  const f = fixture("mail-user");
  const api = createServer(async (req, res) => {
    const authorized =
      req.headers.cookie === "session=fixture" ||
      req.headers.authorization === "Bearer fixture";
    if (!authorized) {
      res.writeHead(403).end();
      return;
    }
    if (req.url?.startsWith("/api/auth/")) {
      res.end(
        JSON.stringify({
          user: { id: "mail-user" },
          session: { userId: "mail-user" },
        }),
      );
      return;
    }
    const method = req.url!.slice("/rpc/".length);
    if (method !== "spaces/list")
      assert.equal(req.headers["x-rakazo-space-id"], f.bot.spaceId);
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const result = await f.core(method, JSON.parse(raw).json);
    res.end(JSON.stringify({ json: result }));
  }).listen(0, "127.0.0.1");
  await once(api, "listening");
  const upstream = api.address();
  assert.ok(upstream && typeof upstream === "object");
  const host = "mail.example.test";
  const app = bindRakazo(
    { host: "127.0.0.1", port: 0, publicHost: host },
    owner,
    (_, res) => res.writeHead(404).end(),
    upstream.port,
  );
  t.after(() => {
    for (const s of [api, app]) {
      s.closeAllConnections();
      s.close();
    }
    rmSync(directory, { recursive: true, force: true });
  });
  await once(app, "listening");
  const address = app.address();
  assert.ok(address && typeof address === "object");
  const post = (headers: Record<string, string>) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = request(
        {
          hostname: "127.0.0.1",
          port: address.port,
          path: "/ext/moa/naver",
          method: "POST",
          headers: { host, ...headers },
        },
        (res) => {
          let body = "";
          res.on("data", (chunk) => (body += chunk));
          res.on("end", () => resolve({ status: res.statusCode!, body }));
        },
      );
      req.on("error", reject);
      req.end(JSON.stringify({ url: "https://untrusted.example.test/" }));
    });
  const mobile = {
    "x-personal": "1",
    "x-moa-mobile": "1",
    authorization: "Bearer fixture",
  };
  const web = {
    "x-personal": "1",
    origin: "https://" + host,
    cookie: "session=fixture",
  };
  for (const input of [
    { ...mobile, authorization: "" },
    { ...web, origin: "https://other.test" },
    { ...mobile, origin: web.origin },
    { ...web, "x-personal": "" },
  ]) {
    assert.equal((await post(input)).status, 403);
  }
  assert.equal(
    (await post({ ...mobile, "x-rakazo-space-id": "wrong-space" })).status,
    400,
  );
  assert.ok(!f.calls.some(({ method }) => method === "bots/create"));
  const result = await post(mobile);
  assert.equal(result.status, 200);
  assert.equal(JSON.parse(result.body).screen, undefined);
  await f.core("computer/release");
  const browser = await post(web);
  assert.equal(browser.status, 200);
  assert.equal(JSON.parse(browser.body).screen, f.screen.url);
  await f.core("computer/release");
  const nonce = "e0877d7c-0bac-4510-8b12-87e661610daf";
  assert.equal(
    (await post({ ...mobile, "x-naver-view": "setup" })).status,
    400,
  );
  assert.equal(
    (await post({ ...web, "x-naver-view": "pay", "x-naver-nonce": nonce }))
      .status,
    400,
  );
  assert.equal(f.calls.filter((c) => c.method === "threads/send").length, 0);
  for (const [session, task] of [
    [web, "agenda"],
    [mobile, "booking"],
    [mobile, "setup"],
  ] as const) {
    const next = await post({
      ...session,
      "x-naver-view": task,
      "x-naver-nonce": nonce,
    });
    assert.equal(next.status, 200);
    assert.deepEqual(JSON.parse(next.body), {
      taskId: "task",
      spaceId: f.bot.spaceId,
      botId: f.bot.id,
    });
    assert.equal(f.calls.at(-1)?.method, "threads/send");
    assert.equal(
      f.calls.at(-1)?.data.clientNonce,
      "naver:" + task + ":" + nonce,
    );
  }
  assert.ok(!JSON.stringify(f.calls).includes("untrusted.example.test"));
});

test("Naver task controls reject arbitrary destinations and need an existing private session", async () => {
  const nonce = "e0877d7c-0bac-4510-8b12-87e661610daf";
  for (const key of [
    "https://example.invalid",
    "__proto__",
    "sendMail",
    "confirm",
    ["agenda"],
  ])
    assert.throws(() => naverRequest(key, nonce));
  assert.throws(() => naverRequest("setup", undefined));
  const f = fixture("member");
  const request = () =>
    openMailBrowser(
      "member",
      f.core,
      true,
      () => true,
      naverRequest("setup", nonce),
    );
  await assert.rejects(request);
  f.bots.push(f.bot);
  f.space.openInvites = 1;
  await assert.rejects(request);
  f.space.openInvites = 0;
  f.machine.controlHolder = "user";
  await assert.rejects(request);
  f.machine.controlHolder = "none";
  f.bot.instructions = originalMailInstructions;
  await assert.rejects(request);
  assert.equal(
    f.calls.some(
      (x) => x.method === "threads/send" || x.method === "bots/create",
    ),
    false,
  );
});
test("Naver presets bind the current chat, send once and never take over the user's screen", async () => {
  const nonce = "e0877d7c-0bac-4510-8b12-87e661610daf";
  for (const [task, word] of [
    ["setup", "IMAP"],
    ["agenda", "캘린더"],
    ["booking", "예약"],
  ]) {
    const f = fixture("member");
    f.bots.push(f.bot);
    const result = await openMailBrowser(
      "member",
      f.core,
      true,
      () => true,
      naverRequest(task, nonce),
    );
    assert.ok("taskId" in result);
    assert.equal(result.taskId, "task");
    const messages = f.calls.filter((x) => x.method === "threads/send");
    assert.equal(messages.length, 1);
    assert.equal(messages[0].data.expectedThreadId, "private-chat");
    assert.equal(messages[0].data.clientNonce, "naver:" + task + ":" + nonce);
    assert.ok(String(messages[0].data.text).includes(word));
    assert.equal(
      f.calls.some((x) => x.method === "computer/takeover"),
      false,
    );
  }
});
test("calendar and place viewer destinations are fixed", async () => {
  for (const [site, host] of [
    ["calendar", "calendar.naver.com"],
    ["map", "map.naver.com"],
  ]) {
    const f = fixture("sites");
    f.bots.push(f.bot);
    await openMailBrowser(
      "sites",
      f.core,
      false,
      () => true,
      naverRequest(site, undefined),
    );
    const inputs = f.calls.filter((x) => x.method === "computer/input");
    assert.deepEqual(inputs[1].data.payload, {
      text: "https://" + host + "/",
      sensitive: true,
    });
  }
});
