import {
  mailBrowserInstructions,
  originalMailInstructions,
  previousNaverInstructions,
  naverTasks,
} from "./mail-browser.prompt";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { Problem } from "./domain";
import { connectNaver } from "./naver-connect";
import type { Browse, Control } from "./naver-page";

// Each call acts as the same verified person in the same Space. No password, page
// content or account session is kept here. An issued app password only passes through
// to the phone that asked for it. The screen is the original core viewer.
type Payload = Record<string, unknown>;
export type Core = (method: string, arg?: Payload) => Promise<unknown>;
const id = z.string().min(1);
const spaceSchema = z.object({ current: z.object({ id }) });
const membersSchema = z.object({
  canManage: z.boolean(),
  members: z.array(z.object({ userId: id, role: id })),
  openInvites: z.number(),
});
const botSchema = z.object({
  id,
  spaceId: id,
  ownerId: id,
  computerMode: id,
  spawnKey: id,
  instructions: z.string(),
  threadId: id.optional(),
  archivedAt: z.string().nullish(),
});
const accessSchema = z.object({
  botId: id,
  access: id,
  owners: z.array(
    z.object({
      userId: id,
      isBotOwner: z.boolean(),
      isSpaceOwner: z.boolean(),
    }),
  ),
  members: z.array(z.unknown()),
  organizationSharing: z.object({ people: z.array(z.unknown()) }).optional(),
  canRestrictReason: z.string().nullable(),
  updatedAt: id,
});
const statusSchema = z.object({
  botId: id,
  shared: z.boolean().optional(),
  mode: id,
  state: id,
  kind: id,
  controlHolder: id,
  controlLeaseId: id.nullish(),
  controlBotId: id.nullish(),
  controlledByOther: z.boolean().optional(),
  busyBotName: z.string().nullish(),
  takeoverRequested: z.boolean().optional(),
});
export function browserRpc(
  port: number,
  credentials: Record<string, string>,
  space?: string,
): Core {
  const origin = "http://127.0.0.1:" + port;
  return async (method, arg = {}) => {
    const response = await fetch(origin + "/rpc/" + method, {
      method: "POST",
      headers: {
        ...credentials,
        origin,
        "content-type": "application/json",
        ...(space ? { "x-rakazo-space-id": space } : {}),
      },
      body: JSON.stringify({ json: arg }),
      redirect: "error",
      signal: AbortSignal.timeout(method === "computer/boot" ? 65000 : 12000),
    });
    const data = (await response.json()) as { json?: unknown };
    if (!response.ok || !data?.json) {
      if (response.status === 409)
        throw new Problem(
          "이미 사용 중인 화면이에요. 먼저 기존 화면을 닫아 주세요.",
        );
      if (
        response.status === 400 &&
        /computer limit/i.test(
          z.object({ message: z.string() }).safeParse(data?.json).data
            ?.message ?? "",
        )
      )
        throw new Problem(
          "전용 컴퓨터 한도에 도달했어요. 사용 중인 컴퓨터를 확인해 주세요.",
        );
      throw new Problem(
        "네이버 전용 브라우저를 열지 못했어요. 잠시 뒤 다시 시도해 주세요.",
      );
    }
    if (method === "spaces/list") {
      const id = spaceSchema.parse(data.json).current.id;
      if (
        typeof id !== "string" ||
        !matchId.test(id) ||
        (space && space !== id)
      )
        throw new Problem(restricted);
      space = id;
    }
    return data.json;
  };
}
const pending = new Set<string>();
const sites = {
  mail: "https://mail.naver.com/",
  calendar: "https://calendar.naver.com/",
  map: "https://map.naver.com/",
} as const;
export function naverRequest(view: unknown, nonce: unknown) {
  if (view === "imap" || view === "password") return { connect: view } as const;
  if (view === "setup" || view === "agenda" || view === "booking") {
    if (typeof nonce !== "string" || !z.uuid().safeParse(nonce).success)
      throw new Problem("요청 번호를 확인해 주세요.");
    return { task: view, nonce } as const;
  }
  if (
    view === undefined ||
    view === "mail" ||
    view === "calendar" ||
    view === "map"
  )
    return { site: view ?? "mail" } as const;
  throw new Problem("지원하지 않는 네이버 기능이에요.");
}
const busy =
  "전용 브라우저를 사용 중이에요. 기존 화면을 닫고 다시 열어 주세요.";
const restricted =
  "본인만 참여하는 개인 공간에서 전용 브라우저를 열 수 있어요.";
const unavailable = "전용 봇과 컴퓨터의 공유 설정을 확인해 주세요.";
const matchId = /^[a-z0-9-]{8,80}$/i;

export async function openMailBrowser(
  account: string,
  core: Core,
  mobile: boolean,
  isOpen = () => true,
  request = naverRequest(undefined, undefined),
  pages?: (control: Control) => Browse,
) {
  // 앱이 90초에 요청을 끊으므로 화면을 치우고 돌려줄 시간을 남기고 멈춘다.
  const budget = AbortSignal.timeout(60000);
  if (request.connect && (!mobile || !pages))
    throw new Problem("네이버 연결은 휴대폰 앱에서 진행해 주세요.");
  if (pending.has(account))
    throw new Problem("이미 네이버 메일을 열고 있어요.");
  pending.add(account);
  try {
    const { current } = spaceSchema.parse(await core("spaces/list"));
    const spaceId = current?.id;
    if (typeof spaceId !== "string" || !matchId.test(spaceId))
      throw new Problem(restricted);
    const verifySpace = async () => {
      const s = membersSchema.parse(
        await core("spaces/members/list", { spaceId }),
      );
      if (
        !s.canManage ||
        s.members.length !== 1 ||
        s.members[0].userId !== account ||
        s.members[0].role !== "owner" ||
        s.openInvites !== 0
      )
        throw new Problem(restricted);
    };
    await verifySpace();
    const spawnKey = "personal:naver:" + account;
    const roster = z
      .array(z.object({ id, spawnKey: z.string().nullish() }))
      .parse(await core("bots/list"));
    const existing = roster.find((item) => item.spawnKey === spawnKey);
    const initial = !existing;
    if (initial && request.task)
      throw new Problem(
        "먼저 브라우저 열기에서 네이버에 로그인하고 화면을 닫아 주세요.",
      );
    const b = botSchema.parse(
      // The list omits private instructions. Check the complete record before reusing a computer.
      existing
        ? await core("bots/get", { botId: existing.id })
        : await core("bots/create", {
            name: "네이버 비서",
            description:
              "내가 맡긴 메일과 일정 확인, 예약 준비를 돕는 전용 브라우저",
            instructions: mailBrowserInstructions,
            spawnKey,
            computerMode: "dedicated",
            notifyOnFinish: false,
            dailyCheckIns: false,
            fleetManagement: false,
          }),
    );
    if (
      (existing && existing.id !== b.id) ||
      (b.instructions !== mailBrowserInstructions &&
        !(
          existing &&
          (previousNaverInstructions.includes(b.instructions) ||
            b.instructions === originalMailInstructions)
        )) ||
      b.ownerId !== account ||
      b.spaceId !== spaceId ||
      b.computerMode !== "dedicated" ||
      b.spawnKey !== spawnKey ||
      b.archivedAt ||
      !b.id
    )
      throw new Problem(unavailable);
    if (b.instructions === originalMailInstructions && request.site !== "mail")
      throw new Problem(
        "기존 메일 전용 봇의 권한을 유지했어요. 메일만 열 수 있어요.",
      );
    const target = { botId: b.id };
    const validate = (input: unknown) => {
      const access = accessSchema.parse(input);
      if (
        access.botId !== b.id ||
        access.owners.length !== 1 ||
        access.owners[0].userId !== account ||
        !access.owners[0].isBotOwner ||
        !access.owners[0].isSpaceOwner ||
        access.members.length ||
        access.organizationSharing?.people?.length ||
        access.canRestrictReason
      )
        throw new Problem(unavailable);
      return access;
    };
    let access = validate(await core("bots/getAccess", target));
    if (access.access === "space") {
      access = validate(
        await core("bots/setAccess", {
          ...target,
          access: "selected",
          members: [],
          expectedUpdatedAt: access.updatedAt,
        }),
      );
    }
    if (access.access !== "selected") throw new Problem(unavailable);
    // 앱 비밀번호를 직접 만들라고 안내하던 봇이다. 바꾸지 못해도 화면은 열고 다음에 다시 바꾼다.
    if (previousNaverInstructions.includes(b.instructions))
      await core("bots/update", {
        ...target,
        instructions: mailBrowserInstructions,
        expectedInstructions: b.instructions,
      }).catch(() => {});
    const readStatus = async () =>
      statusSchema.parse(await core("computer/status", target));
    let status = await readStatus();
    const free = () =>
      status.botId === b.id &&
      !status.shared &&
      status.mode === "dedicated" &&
      status.kind === "docker" &&
      status.controlHolder === "none" &&
      !status.controlledByOther &&
      !status.busyBotName &&
      !status.takeoverRequested;
    if (!free()) throw new Problem(busy);
    const cold = status.state !== "running";
    if (cold && status.state !== "booting")
      status = statusSchema.parse(await core("computer/boot", target));
    for (
      let i = 0;
      status.state === "booting" && free() && i < 12 && isOpen();
      i++
    ) {
      await sleep(1000);
      status = await readStatus();
    }
    if (status.state !== "running" || !free())
      throw new Problem(
        "전용 컴퓨터가 준비 중이에요. 잠시 뒤 다시 열어 주세요.",
      );
    await verifySpace();
    const checked = validate(await core("bots/getAccess", target));
    if (checked.access !== "selected" || !isOpen())
      throw new Problem(unavailable);
    if (request.task) {
      if (!b.threadId) throw new Problem(unavailable);
      const receipt = z.object({ taskId: id, runId: id }).parse(
        await core("threads/send", {
          ...target,
          expectedThreadId: b.threadId,
          clientNonce: "naver:" + request.task + ":" + request.nonce,
          text: naverTasks[request.task],
        }),
      );
      return { ...target, spaceId, taskId: receipt.taskId };
    }
    const { leaseId } = z
      .object({ leaseId: id })
      .parse(
        await core("computer/takeover", { ...target, existingLease: "reject" }),
      );
    if (!leaseId) throw new Problem(busy);
    let kept = false;
    const release = async () => {
      if (!kept)
        await core("computer/release", { ...target, leaseId }).catch(() => {});
    };
    // 비밀번호가 보이는 화면이 남았다. 90초 뒤 봇에게 풀리지 않게 제어권을 늘리며 다시 끈다.
    const keepControl = async () => {
      kept = true;
      for (let left = 10; left; left--) {
        await new Promise((next) => setTimeout(next, 20000).unref());
        try {
          await core("computer/heartbeat", {
            ...target,
            controlLeaseId: leaseId,
          });
          await core("computer/stop", target);
          kept = false;
          return await release();
        } catch {
          // 다음 차례에 다시 시도한다.
        }
      }
    };
    try {
      const screen = z.object({ url: id }).parse(
        await core("computer/screenUrl", {
          ...target,
          controlLeaseId: leaseId,
        }),
      );
      if (!screen.url)
        throw new Problem("화면이 준비되지 않았어요. 다시 열어 주세요.");
      const url = new URL(screen.url, "http://127.0.0.1");
      if (!/^\/novnc\/session\/control\/[A-Za-z0-9._-]+\//.test(url.pathname))
        throw new Problem(unavailable);
      if (cold) await sleep(1600);
      const check = await readStatus();
      if (
        !isOpen() ||
        check.botId !== b.id ||
        check.shared ||
        check.state !== "running" ||
        check.kind !== "docker" ||
        check.controlLeaseId !== leaseId ||
        check.controlBotId !== b.id ||
        check.controlHolder !== "user" ||
        check.controlledByOther ||
        check.mode !== "dedicated"
      )
        throw new Problem(busy);
      if (request.connect) {
        const result = await connectNaver({
          connect: request.connect,
          core,
          browse: pages!({
            account,
            space: spaceId,
            bot: b.id,
            lease: leaseId,
          }),
          botId: b.id,
          leaseId,
          isOpen,
          signal: budget,
          keepControl: () => void keepControl(),
        });
        // 화면을 넘길 때는 제어권을 쥔 채 돌려주고 앱이 그 화면을 연다.
        if (result.state === "handoff")
          return { ...result, botId: b.id, spaceId, leaseId };
        await release();
        return result;
      }
      const mailboxURL = sites[request.site];
      const loginURL =
        "https://nid.naver.com/nidlogin.login?url=" +
        encodeURIComponent(mailboxURL);
      for (const [kind, payload] of [
        ["key", { key: "ctrl+l" }],
        ["clipboard", { text: initial ? loginURL : mailboxURL }],
        ["key", { key: "Return" }],
      ] as const) {
        if (!isOpen()) throw new Problem(busy);
        z.object({ ok: z.literal(true) }).parse(
          await core("computer/input", {
            ...target,
            kind,
            payload: { ...payload, sensitive: true },
          }),
        );
      }
      return {
        botId: b.id,
        spaceId,
        leaseId,
        ...(mobile ? {} : { screen: url.pathname + url.search + url.hash }),
      };
    } catch (error) {
      await release();
      throw error;
    }
  } finally {
    pending.delete(account);
  }
}
