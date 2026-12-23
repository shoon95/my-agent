import { createHash, randomBytes } from "node:crypto";
import type { PersonConnection, PersonSettings } from "@rakazo/contracts";
import {
  ClientError,
  PERSON_LABEL_MAX_LENGTH,
  personNameLine,
  sharedAccountName,
} from "@rakazo/core";
import type { PrismaClient } from "../database/client.js";
import { Prisma } from "../database/client.js";
import { isForeignKeyViolation } from "../database/prisma-errors.js";
import { runAsSystem } from "../database/row-security.js";
import { withTransactionRetry } from "../database/transaction-retry.js";

const INVITE_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_OPEN_PERSON_INVITES = 5;

type Tx = Prisma.TransactionClient;
type PersonActor = { userId: string; spaceId: string };
type LinkRow = { id: string; userAId: string; userBId: string; inviterId: string; status: string };

/** 없는 번호, 남의 연결, 끝난 연결의 답이 모두 같다. 갈라지면 셋째 계정이 연결이 있는지 안다. */
export const connectionNotFound = () =>
  new ClientError("NOT_FOUND", "This connection was not found");
/** 모르는 코드, 만료, 이미 쓴 것, 내 것, 나를 차단했거나 꺼졌거나 지워진 계정의 답이 모두 같다. */
const inviteNotFound = () => new ClientError("NOT_FOUND", "This invite is invalid or has expired");

const linkState = (link: Pick<LinkRow, "status" | "inviterId">, userId: string) =>
  link.status === "active" ? "connected" : link.inviterId === userId ? "needs_confirm" : "waiting";

const hashCode = (code: string) => createHash("sha256").update(code).digest("hex");

function change<T>(prisma: PrismaClient, reason: string, run: (tx: Tx) => Promise<T>): Promise<T> {
  return runAsSystem(reason, () =>
    withTransactionRetry(() =>
      prisma.$transaction(run, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }),
    ),
  );
}

export { change as changePeople };

/**
 * `spaceIds` 가운데 이 사람이 혼자 쓰는 공간. 공용 달력은 공간 사람이 모두 고치므로, 다른 사람이
 * 들어오거나 본인이 나가거나 공간이 없어지면 그 달력은 곧바로 연결에 쓰이지 않는다.
 */
export async function soloSpaces(
  db: Pick<PrismaClient, "space">,
  userId: string,
  spaceIds: string[],
): Promise<Set<string>> {
  const spaces = await db.space.findMany({
    where: {
      id: { in: spaceIds },
      deletingAt: null,
      memberships: { some: { userId }, none: { userId: { not: userId } } },
    },
    select: { id: true },
  });
  return new Set(spaces.map((space) => space.id));
}

/** 끊기거나 약속이 끝난 요청에서 비우는 것. 하루 상한을 세는 두 사람과 보낸 때는 남는다. */
export const FORGOTTEN_MATCH = {
  ...{ fromDay: "", days: 0, minutes: 0 },
  ...{ slots: [], offered: [], expiresAt: new Date(0) },
} satisfies Prisma.PersonMatchUpdateManyMutationInput;

async function saveSide(tx: Tx, actor: PersonActor, linkId: string, input: PersonSettings) {
  const { userId, spaceId } = actor;
  const label = personNameLine(input.label);
  if (!label || label.length > PERSON_LABEL_MAX_LENGTH)
    throw new ClientError("BAD_REQUEST", "Use 1 to 40 characters with a letter or number");
  if (!(await soloSpaces(tx, userId, [spaceId])).has(spaceId))
    throw new ClientError("FORBIDDEN", "Only a Space you use alone can be connected");
  const side = { spaceId, label, ...input.hours, days: [...new Set(input.hours.days)] };
  await tx.personLinkSide.upsert({
    where: { linkId_userId: { linkId, userId } },
    create: { linkId, userId, ...side },
    update: side,
  });
}

/** 끊기, 차단, 확인, 설정은 모두 이 잠금부터 잡는다. 먼저 끊으면 뒤의 것은 연결을 찾지 못한다. */
export async function lockLink(tx: Tx, id: string, userId: string): Promise<LinkRow> {
  const [link] = await tx.$queryRaw<LinkRow[]>`
    SELECT id, "userAId", "userBId", "inviterId", status FROM person_links
    WHERE id = ${id} AND ${userId} IN ("userAId", "userBId") FOR UPDATE`;
  if (!link) throw connectionNotFound();
  return link;
}

async function requireNoBlock(tx: Tx, userId: string, otherId: string): Promise<void> {
  const blocks = await tx.personBlock.findMany({
    where: {
      OR: [
        { userId, blockedUserId: otherId },
        { userId: otherId, blockedUserId: userId },
      ],
    },
    select: { userId: true },
  });
  if (blocks.some((block) => block.userId === userId))
    throw new ClientError("CONFLICT", "Unblock this person first");
  if (blocks.length) throw inviteNotFound();
}

async function openInvite(tx: Tx, userId: string, code: string) {
  const invite = await tx.personInvite.findUnique({
    where: {
      tokenHash: hashCode(code),
      expiresAt: { gt: new Date() },
      createdBy: { deactivatedAt: null },
    },
    select: { tokenHash: true, createdByUserId: true, createdBy: { select: { name: true } } },
  });
  if (!invite || invite.createdByUserId === userId) throw inviteNotFound();
  await requireNoBlock(tx, userId, invite.createdByUserId);
  return invite;
}

export async function createPersonInvite(prisma: PrismaClient, userId: string) {
  const code = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS);
  await change(prisma, "invite another person to connect", async (tx) => {
    // 동시에 만들어도 열린 초대가 상한을 넘지 않게 한 줄로 세운다.
    await tx.$queryRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`person-invite:${userId}`}, 0))::text AS "lock"`;
    await tx.personInvite.deleteMany({
      where: { createdByUserId: userId, expiresAt: { lte: new Date() } },
    });
    const open = await tx.personInvite.count({ where: { createdByUserId: userId } });
    if (open >= MAX_OPEN_PERSON_INVITES)
      throw new ClientError(
        "TOO_MANY_REQUESTS",
        "Too many open invites; wait for one to be used or expire",
      );
    await tx.personInvite.create({
      data: { tokenHash: hashCode(code), createdByUserId: userId, expiresAt },
    });
  });
  return { code, expiresAt };
}

export function previewPersonInvite(prisma: PrismaClient, userId: string, code: string) {
  return change(prisma, "show who sent a person invite", async (tx) => ({
    name: sharedAccountName((await openInvite(tx, userId, code)).createdBy.name),
  }));
}

/**
 * 받아들이면 초대한 사람의 확인을 기다리고 null을 돌려준다. 이미 목록에 있는 사람이면 초대도 설정도
 * 쓰지 않고 그 연결의 상태를 돌려준다.
 */
export async function acceptPersonInvite(
  prisma: PrismaClient,
  actor: PersonActor,
  code: string,
  settings: PersonSettings,
): Promise<ReturnType<typeof linkState> | null> {
  return change(prisma, "accept a person invite", async (tx) => {
    const invite = await openInvite(tx, actor.userId, code);
    const inviterId = invite.createdByUserId;
    const [userAId, userBId] = [actor.userId, inviterId].sort() as [string, string];
    const pair = { userAId, userBId, inviterId, status: "pending" };
    const [link] = await tx.personLink
      .createManyAndReturn({ data: pair, skipDuplicates: true })
      .catch((error: unknown) => {
        // 그사이 초대한 계정이 지워졌다.
        throw isForeignKeyViolation(error) ? inviteNotFound() : error;
      });
    if (!link) {
      const kept = await tx.personLink.findUnique({
        where: { userAId_userBId: { userAId, userBId } },
      });
      // 그사이에 끊겼다.
      if (!kept) throw inviteNotFound();
      return linkState(kept, actor.userId);
    }
    // 같은 쌍의 차단이 진행 중이었다면 위에서 기다렸으므로, 이제 그 차단이 보인다.
    await requireNoBlock(tx, actor.userId, inviterId);
    const used = await tx.personInvite.deleteMany({
      where: { tokenHash: invite.tokenHash, expiresAt: { gt: new Date() } },
    });
    if (used.count !== 1) throw inviteNotFound();
    await saveSide(tx, actor, link.id, settings);
    return null;
  });
}

/** 초대한 사람이 누가 받아들였는지 보고 누른다. 이때부터 이어진다. */
export async function confirmPersonLink(
  prisma: PrismaClient,
  actor: PersonActor,
  id: string,
  settings: PersonSettings,
): Promise<void> {
  await change(prisma, "confirm a connection between two people", async (tx) => {
    const link = await lockLink(tx, id, actor.userId);
    if (link.inviterId !== actor.userId) throw connectionNotFound();
    await saveSide(tx, actor, id, settings);
    await tx.personLink.update({ where: { id }, data: { status: "active" } });
  });
}

export async function updatePersonLink(
  prisma: PrismaClient,
  actor: PersonActor,
  id: string,
  settings: PersonSettings,
): Promise<void> {
  await change(prisma, "change one side of a connection", async (tx) => {
    const link = await lockLink(tx, id, actor.userId);
    if (link.status === "pending" && link.inviterId === actor.userId) throw connectionNotFound();
    await saveSide(tx, actor, id, settings);
  });
}

/** 두 설정과 끊는 사람의 열린 초대를 지운다. 남은 초대가 끊을 때만 통하면 차단이 드러난다. */
export async function endPersonLink(
  prisma: PrismaClient,
  userId: string,
  id: string,
  block: boolean,
): Promise<void> {
  await change(prisma, "end a connection between two people", async (tx) => {
    const link = await lockLink(tx, id, userId);
    if (block) {
      const blockedUserId = link.userAId === userId ? link.userBId : link.userAId;
      const [side, other] = await Promise.all([
        tx.personLinkSide.findUnique({ where: { linkId_userId: { linkId: id, userId } } }),
        tx.user.findUniqueOrThrow({ where: { id: blockedUserId }, select: { name: true } }),
      ]);
      await tx.personBlock.create({
        data: { userId, blockedUserId, label: side?.label ?? sharedAccountName(other.name) },
      });
    }
    // 맞추기는 연결이 없으면 찾을 수 없다. 남는 행에는 언제의 약속인지 두지 않는다.
    await tx.personMatch.updateMany({ where: { linkId: id }, data: FORGOTTEN_MATCH });
    await tx.personLink.delete({ where: { id } });
    await tx.personInvite.deleteMany({ where: { createdByUserId: userId } });
  });
}

export async function unblockPerson(
  prisma: PrismaClient,
  userId: string,
  id: string,
): Promise<void> {
  const removed = await change(prisma, "unblock a person", (tx) =>
    tx.personBlock.deleteMany({ where: { id, userId } }),
  );
  if (!removed.count) throw connectionNotFound();
}

/** 부른 사람의 권한으로 읽는다. 상대 쪽 설정은 행 수준 권한에서도 걸러진다. */
export async function listPeople(
  prisma: PrismaClient,
  userId: string,
): Promise<PersonConnection[]> {
  const name = { select: { name: true } };
  const found = await prisma.personLink.findMany({
    where: { OR: [{ userAId: userId }, { userBId: userId }] },
    include: { sides: { where: { userId } }, userA: name, userB: name },
    orderBy: { id: "asc" },
  });
  const blocks = await prisma.personBlock.findMany({ where: { userId }, orderBy: { id: "asc" } });
  // 두 읽기 사이에 차단하면 앞서 읽은 연결은 이미 지워진 것이다.
  const blocked = new Set(blocks.map((block) => block.blockedUserId));
  const links = found.filter(
    ({ userAId, userBId }) => !blocked.has(userAId) && !blocked.has(userBId),
  );
  const solo = await soloSpaces(
    prisma,
    userId,
    links.flatMap((link) => link.sides.map((side) => side.spaceId)),
  );
  return [
    ...links.map((link): PersonConnection => {
      const [side] = link.sides;
      return {
        id: link.id,
        state: linkState(link, userId),
        name: sharedAccountName((link.userAId === userId ? link.userB : link.userA).name),
        settings: side
          ? {
              label: side.label,
              hours: {
                days: side.days,
                startMinute: side.startMinute,
                endMinute: side.endMinute,
                timeZone: side.timeZone,
              },
              calendarReady: solo.has(side.spaceId),
            }
          : null,
      };
    }),
    ...blocks.map(({ id, label }) => ({
      id,
      state: "blocked" as const,
      name: label,
      settings: null,
    })),
  ];
}
