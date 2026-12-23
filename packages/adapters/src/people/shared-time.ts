import { canAskForDays, errorCode, personNameLine, roomToMeet } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { requestPersonMatch } from "@rakazo/db";
import { z } from "zod";
import type { FleetCardSummary } from "../approvals/approval-ask.js";
import { ownPrivateRun } from "../personal-calendar/native-calendar.js";
import type { RunContext } from "../runs/assembly/run-context.js";
import type { ToolHandler } from "../runs/tools/run-tool-gate.js";
import type { ToolRequest } from "../runs/tools/run-tool-request.js";
import { refusal } from "../runs/turn/tool-refusal.js";
import { cardName } from "../tools/fleet/fleet-fields.js";
import {
  HOURS_CHANGED,
  NO_TIME_TO_MEET,
  NOW_TELLING,
  notConnected,
  SHARED_TIME_ARGS_ERROR,
  SHARED_TIME_NOT_ALLOWED,
  SHARED_TIME_REFUSALS,
  SHARED_TIME_SENT,
  SHARED_TIME_UNAVAILABLE,
  sameName,
} from "./shared-time.prompt.js";
import { REQUEST_SHARED_TIME, sharedTimeArgs } from "./shared-time.tool-definition.js";

type Asked = z.infer<typeof sharedTimeArgs>;

/**
 * 승인에 저장하는 부탁. 카드가 말한 사람의 연결, 그 사람에게 보여 주는 시간, 일정이 드러난다고 알렸는지를 함께
 * 적는다. 누른 뒤 하나라도 카드와 달라졌으면 보내지 않는다.
 */
const approvedArgs = sharedTimeArgs.extend({
  connection: z.string(),
  hours: z.string(),
  told: z.boolean(),
});

/** 이어진 사람. 이름은 내가 붙인 것만 쓴다. 상대가 정하는 계정 이름은 봇에게 주지 않는다. */
const connectedPeople = (prisma: PrismaClient, userId: string) =>
  prisma.personLinkSide.findMany({
    where: { userId, link: { status: "active" } },
    orderBy: { linkId: "asc" },
  });

type Side = Awaited<ReturnType<typeof connectedPeople>>[number];
/** 요일을 고른 차례는 상관없다. */
const hoursKey = ({ days, startMinute, endMinute, timeZone }: Side) =>
  JSON.stringify([[...days].sort(), startMinute, endMinute, timeZone]);

/** 지금 본인만 보는 대화다. */
const readByOwnerOnly = async (
  prisma: PrismaClient,
  { id, userId }: { id: string; userId: string },
) => (await prisma.run.count({ where: { ...ownPrivateRun(userId), id } })) > 0;

/**
 * 본인이 앱에서 쓴 말로 시작했고 본인만 보는 대화이며, 이어진 사람이 있을 때만 도구를 보인다. 누른 승인이 남은
 * 실행에는 그사이 연결이 끊기거나 다른 사람이 공간에 들어와도 보여, 못 보낸 까닭으로 끝나게 한다.
 */
export async function sharedTimeAvailable(
  prisma: PrismaClient,
  run: { id: string; userId: string },
  source: { role: string; authorUserId: string | null } | null,
): Promise<boolean> {
  if (source?.role !== "user" || source.authorUserId !== run.userId) return false;
  const [someone] = await connectedPeople(prisma, run.userId);
  if (someone && (await readByOwnerOnly(prisma, run))) return true;
  const approved = { runId: run.id, kind: REQUEST_SHARED_TIME, status: "approved" };
  return Boolean(await prisma.externalEffect.findFirst({ where: approved }));
}

const nameKey = (name: string) => personNameLine(name).normalize("NFC").toLowerCase();

/** 본인의 날과 시간만 보고 아는 까닭. 카드를 띄우기 전과 누른 뒤에 똑같이 본다. */
function checkTime({ from_day: fromDay, days, minutes }: Asked, side: Side) {
  const now = new Date();
  const match = { fromDay, days, minutes };
  if (!canAskForDays(match, side.timeZone, now))
    return { refused: SHARED_TIME_REFUSALS.BAD_REQUEST };
  const room = roomToMeet(match, side, now);
  return { refused: room === "none" ? NO_TIME_TO_MEET : undefined, telling: room === "few" };
}

/** 카드를 띄우기 전에 누구에게 가는지 정한다. 서버가 거절할 까닭은 누른 뒤에만 알 수 있다. */
export async function prepareSharedTime(
  ctx: RunContext,
  request: ToolRequest,
): Promise<{ error: string } | undefined> {
  if (request.name !== REQUEST_SHARED_TIME || request.nextApprovedTool === REQUEST_SHARED_TIME)
    return undefined;
  const parsed = sharedTimeArgs.safeParse(request.args);
  if (!parsed.success) return refusal("shared_time_invalid", SHARED_TIME_ARGS_ERROR);
  if (!(await readByOwnerOnly(ctx.deps.prisma, ctx.run)))
    return refusal("shared_time_unavailable", SHARED_TIME_UNAVAILABLE);
  const people = await connectedPeople(ctx.deps.prisma, ctx.run.userId);
  const [person, another] = people.filter(
    ({ label }) => nameKey(label) === nameKey(parsed.data.person),
  );
  if (!person) return refusal("shared_time_person", notConnected(people.map(({ label }) => label)));
  if (another) return refusal("shared_time_same_name", sameName(person.label));
  const asked = { ...parsed.data, person: person.label };
  const { refused, telling = false } = checkTime(asked, person);
  if (refused) return refusal("shared_time_days", refused);
  request.args = { ...asked, connection: person.linkId, hours: hoursKey(person), told: telling };
  request.effectRequest = request.args;
  request.fleetSummary = sharedTimeCard(asked, person, telling);
  return undefined;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const clock = (minute: number) =>
  [Math.floor(minute / 60), minute % 60].map((part) => String(part).padStart(2, "0")).join(":");

function sharedTimeCard(asked: Asked, side: Side, telling: boolean): FleetCardSummary {
  const { from_day, days, minutes } = asked;
  const dayText = (after: number) => {
    const day = new Date(from_day);
    day.setUTCDate(day.getUTCDate() + after);
    return `${WEEKDAYS[day.getUTCDay()]} ${day.toISOString().slice(0, 10)}`;
  };
  const when = days === 1 ? dayText(0) : `${dayText(0)} – ${dayText(days - 1)}`;
  const shown = WEEKDAYS.filter((_, day) => side.days.includes(day));
  const weekdays = shown.length === 7 ? "every day" : shown.join(", ");
  return {
    title: `Ask ${cardName(asked.person)} for a shared time?`,
    lines: [
      `${when} · ${minutes} minutes`,
      `Within the days and hours you show them: ${weekdays} ${clock(side.startMinute)}–${clock(side.endMinute)}. Days and hours are in the ${side.timeZone} time zone.`,
      "They may see a few times when your calendar is free.",
      ...(telling
        ? ["There is little time to choose from, so they could guess most of your schedule then."]
        : []),
      "If you declined their request in the last two days, they will be able to tell.",
    ],
  };
}

/** 승인을 이어 갈 때 봇에게 다시 보이는 부탁. 봇이 적은 것만 남긴다. */
export const sharedTimeCallArgs = (request: unknown): unknown =>
  sharedTimeArgs.safeParse(request).data ?? {};

export const requestSharedTime: ToolHandler = async (ctx, call) => {
  const approved = approvedArgs.safeParse(call.args);
  // 본인이 누른 승인을 넘겨받은 호출만 보낸다. 문지기가 카드 없이 통과시켜도 여기서 멈춘다.
  if (!approved.success || !call.claimedEffect || call.bypassApproval)
    return call.finish({ error: SHARED_TIME_NOT_ALLOWED });
  const { prisma, deploymentLabs = [] } = ctx.deps;
  const { userId } = ctx.run;
  // 다른 사람도 보는 대화가 됐으면 이어진 사람의 이름도 적지 않는다.
  if (!(await readByOwnerOnly(prisma, ctx.run)))
    return call.finish({ error: SHARED_TIME_UNAVAILABLE });
  const { connection, person, from_day: fromDay, days, minutes, hours, told } = approved.data;
  const people = await connectedPeople(prisma, userId);
  const gone = { error: notConnected(people.map(({ label }) => label)) };
  const side = people.find(({ linkId, label }) => linkId === connection && label === person);
  if (!side) return call.finish(gone);
  if (hoursKey(side) !== hours) return call.finish({ error: HOURS_CHANGED });
  const { refused, telling } = checkTime(approved.data, side);
  if (refused) return call.finish({ error: refused });
  if (telling && !told) return call.finish({ error: NOW_TELLING });
  try {
    const match = { id: connection, fromDay, days, minutes };
    await requestPersonMatch(prisma, userId, match, deploymentLabs.includes("calendar"));
  } catch (error) {
    const code = errorCode(error);
    if (code === "NOT_FOUND") return call.finish(gone);
    const why = SHARED_TIME_REFUSALS[code as keyof typeof SHARED_TIME_REFUSALS];
    if (!why) throw error;
    return call.finish({ error: why });
  }
  return call.finish(SHARED_TIME_SENT);
};
