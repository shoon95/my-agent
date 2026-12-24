import { canAskForDays, errorCode, personNameLine, roomToMeet, say } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { connectedPeople, requestPersonMatch } from "@rakazo/db";
import { z } from "zod";
import type { FleetCardSummary } from "../approvals/approval-ask.js";
import { ownPrivateRun } from "../personal-calendar/native-calendar.js";
import type { RunContext } from "../runs/assembly/run-context.js";
import type { ToolHandler } from "../runs/tools/run-tool-gate.js";
import type { ToolRequest } from "../runs/tools/run-tool-request.js";
import { refusal } from "../runs/turn/tool-refusal.js";
import type { CardValues } from "../tools/fleet/fleet-fields.js";
import { fleetCard } from "../tools/fleet/fleet-fields.js";
import type { SharedTimeRefusal } from "./shared-time.prompt.js";
import {
  SHARED_TIME_ARGS_ERROR,
  SHARED_TIME_NOT_ALLOWED,
  SHARED_TIME_REFUSALS,
  SHARED_TIME_SENT,
  SHARED_TIME_UNAVAILABLE,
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

/** 내가 이 이름을 붙인 한 사람. 상대가 정한 계정 이름으로는 찾지 않는다. */
function onePerson(people: Side[], name: string): Side | "NOT_FOUND" | "SAME_NAME" {
  const [person, another] = people.filter(({ label }) => nameKey(label) === nameKey(name));
  return another ? "SAME_NAME" : (person ?? "NOT_FOUND");
}

type Time = { refused?: SharedTimeRefusal; telling?: boolean };
/** 본인의 날과 시간만 보고 아는 까닭. 카드를 띄우기 전과 누른 뒤에 똑같이 본다. */
function checkTime({ from_day: fromDay, days, minutes }: Asked, side: Side): Time {
  const now = new Date();
  const match = { fromDay, days, minutes };
  if (!canAskForDays(match, side.timeZone, now)) return { refused: "BAD_REQUEST" };
  const room = roomToMeet(match, side, now);
  return room === "none" ? { refused: "NO_TIME" } : { telling: room === "few" };
}

/** 카드에 적힌 것과 달라져 보내지 않을 까닭. */
export function changedSinceCard(
  approved: z.infer<typeof approvedArgs>,
  people: Side[],
): SharedTimeRefusal | undefined {
  const person = onePerson(people, approved.person);
  if (typeof person === "string") return person;
  if (person.linkId !== approved.connection) return "NOT_FOUND";
  if (hoursKey(person) !== approved.hours) return "HOURS_CHANGED";
  const { refused, telling } = checkTime(approved, person);
  return refused ?? (telling && !approved.told ? "NOW_TELLING" : undefined);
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
  const person = onePerson(people, parsed.data.person);
  if (typeof person === "string")
    return refusal("shared_time_person", SHARED_TIME_REFUSALS[person]);
  const asked = { ...parsed.data, person: person.label };
  const { refused, telling = false } = checkTime(asked, person);
  if (refused) return refusal("shared_time_days", SHARED_TIME_REFUSALS[refused]);
  request.args = { ...asked, connection: person.linkId, hours: hoursKey(person), told: telling };
  request.effectRequest = request.args;
  request.fleetSummary = sharedTimeCard(asked, person, telling, ctx.secrets);
  return undefined;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const FROM_MONDAY = [1, 2, 3, 4, 5, 6, 0];
const clock = (minute: number) =>
  [Math.floor(minute / 60), minute % 60].map((part) => String(part).padStart(2, "0")).join(":");

/** 날짜와 시각은 앱이 읽어 앱 언어로 쓴다. 알리는 말은 먼저 둔다. 앱은 그 줄을 접지 않는다. */
function sharedTimeCard(
  asked: Asked,
  side: Side,
  telling: boolean,
  secrets: string[],
): FleetCardSummary {
  const { person, from_day, days, minutes } = asked;
  const dayText = (after: number) => {
    const day = new Date(from_day);
    day.setUTCDate(day.getUTCDate() + after);
    return `${WEEKDAYS[day.getUTCDay()]} ${day.toISOString().slice(0, 10)}`;
  };
  const { timeZone } = side;
  const when =
    days === 1
      ? say("oneDay", dayText(0), timeZone)
      : say("someDays", dayText(0), dayText(days - 1), timeZone);
  const shown = FROM_MONDAY.filter((day) => side.days.includes(day)).map((day) => WEEKDAYS[day]);
  const weekdays = shown.length === 7 ? "Every day" : shown.join(", ");
  const hours = say("weekHours", weekdays, clock(side.startMinute), clock(side.endMinute));
  const rows: CardValues = [
    ["date", when],
    ["meetingLength", say("minutes", String(minutes))],
    // 어느 시간대인지 모르면 시각을 잘못 읽으므로 한 줄에 둔다.
    ["shownHours", hours, ` (${timeZone})`],
  ];
  const { title, lines } = fleetCard("askForTime", [["to", person]], rows, secrets).summary;
  const warnings = [say("seesFreeTimes"), say("tellsDecline")];
  return { title, lines: [...(telling ? [say("tellsSchedule")] : []), ...warnings, ...lines] };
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
  if (!(await readByOwnerOnly(prisma, ctx.run)))
    return call.finish({ error: SHARED_TIME_UNAVAILABLE });
  const { connection: id, from_day: fromDay, days, minutes } = approved.data;
  const match = { id, fromDay, days, minutes };
  const calendarOn = deploymentLabs.includes("calendar");
  try {
    await requestPersonMatch(prisma, ctx.run.userId, match, calendarOn, (people) =>
      changedSinceCard(approved.data, people),
    );
  } catch (error) {
    const why = SHARED_TIME_REFUSALS[errorCode(error) as SharedTimeRefusal];
    if (!why) throw error;
    return call.finish({ error: why });
  }
  return call.finish(SHARED_TIME_SENT);
};
