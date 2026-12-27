import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { PrismaClient } from "@rakazo/db";
import { runAsSystem, runAsTenant, usableMcpServerIn } from "@rakazo/db";
import * as z from "zod";
import { sanitizeConnectorError } from "../integrations/connector-safety.js";
import { needsMcpReauthorization } from "../mcp/mcp-reconnect-card.js";
import type { McpSession } from "../mcp/mcp-transport.js";
import { McpOAuthBroker } from "../mcp/oauth/mcp-oauth.js";
import { McpOAuthDefaultClientSettings } from "../mcp/oauth/mcp-oauth-default-clients.js";
import type { RemoteTransportDependencies } from "../mcp/remote-mcp.js";
import { McpSessions } from "../mcp/sessions/mcp-sessions.js";
import { runRuntimeEnvFromProcess } from "../runs/assembly/run-runtime.js";
import { createSecretStore } from "../secrets/secret-store-factory.js";

const CALENDAR_HOST = "https://calendarmcp.googleapis.com/";
/** 달력이나 일정이 이보다 많으면 나머지는 읽지 않고 빠진 것이 있다고 알린다. */
const MAX_CALENDARS = 50;
const MAX_EVENTS = 250;
/** 직접 고칠 수 있는 달력만 본인 일정으로 본다. 공휴일이나 구독한 남의 달력은 읽기 전용이다. */
const MINE = ["owner", "writer"];

const text = z.string().default("");
const Time = z.union([
  z.object({ dateTime: z.iso.datetime({ offset: true }) }),
  z.object({ date: z.iso.date() }),
]);
const Person = z.object({
  email: text,
  self: z.boolean().optional(),
  resource: z.boolean().optional(),
  responseStatus: z.string().optional(),
});
const Event = z.object({
  id: z.string(),
  status: z.string().optional(),
  summary: text,
  description: text,
  location: text,
  conferenceData: z.object({ videoEntryPoint: z.object({ uri: text }).optional() }).optional(),
  start: Time,
  end: Time,
  organizer: Person.optional(),
  attendees: z.array(Person).default([]),
});
// 비어 있으면 Google은 목록 칸을 아예 보내지 않는다.
const Calendars = z.object({
  calendars: z.array(z.object({ id: z.string() })).default([]),
  nextPageToken: z.string().optional(),
});
const Events = z.object({
  accessRole: z.string(),
  events: z.array(Event).default([]),
  nextPageToken: z.string().optional(),
});

/** 시각은 Google이 준 그대로다. 종일 일정은 날짜(yyyy-mm-dd)이고, 끝나는 날은 들어가지 않는다. */
type GoogleEvent = {
  /** 어느 연결에서 읽었는지. 연결을 해제하거나 다른 계정으로 바꾸면 달라진다. */
  connection: string;
  /** 어느 달력에서 읽었는지. */
  calendar: string;
  id: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  notes: string;
  /** 화상 회의 칸의 주소. Meet이 아닐 수도 있고, 없으면 빈 글이다. */
  meeting: string;
  place: string;
  /** 나를 뺀 참석자와 주최자의 메일 주소. */
  people: string[];
};
/** missed는 읽지 못한 계정이나 달력, 일정이 있다는 뜻이다. 연결한 것이 없으면 비어 있고 missed도 false다. */
type GoogleCalendars = { events: GoogleEvent[]; missed: boolean };

function answer<T>(schema: z.ZodType<T>, result: CallToolResult): T {
  if (result.isError) throw new Error("Google Calendar refused the request");
  const [first] = result.content;
  const written = first?.type === "text" ? first.text : "";
  return schema.parse(result.structuredContent ?? JSON.parse(written));
}

function readEvent(
  connection: string,
  calendar: string,
  event: z.infer<typeof Event>,
): GoogleEvent[] {
  const { attendees, organizer } = event;
  const declined = attendees.some((one) => one.self && one.responseStatus === "declined");
  if (event.status === "cancelled" || declined) return [];
  const others = [...attendees, ...(organizer ? [organizer] : [])].filter(
    ({ email, self, resource }) => email && !self && !resource,
  );
  const at = (time: z.infer<typeof Time>) => ("date" in time ? time.date : time.dateTime);
  return [
    {
      connection,
      calendar,
      id: event.id,
      title: event.summary.slice(0, 100),
      start: at(event.start),
      end: at(event.end),
      allDay: "date" in event.start,
      notes: event.description.slice(0, 4000),
      meeting: event.conferenceData?.videoEntryPoint?.uri ?? "",
      place: event.location.slice(0, 1000),
      people: [...new Set(others.map(({ email }) => email.toLowerCase()))],
    },
  ];
}

async function readAccount(
  connection: string,
  session: McpSession,
  range: { from: Date; to: Date },
  signal: AbortSignal,
): Promise<GoogleCalendars> {
  const list = answer(
    Calendars,
    await session.callTool("list_calendars", { pageSize: MAX_CALENDARS }, { signal }),
  );
  const read = await Promise.allSettled(
    list.calendars.map(async ({ id }) => ({
      calendar: id,
      ...answer(
        Events,
        await session.callTool(
          "list_events",
          {
            calendarId: id,
            startTime: range.from.toISOString(),
            endTime: range.to.toISOString(),
            orderBy: "startTime",
            pageSize: MAX_EVENTS,
          },
          { signal },
        ),
      ),
    })),
  );
  const mine = read.flatMap((one) =>
    one.status === "fulfilled" && MINE.includes(one.value.accessRole) ? one.value : [],
  );
  return {
    events: mine.flatMap(({ calendar, events }) =>
      events.flatMap((event) => readEvent(connection, calendar, event)),
    ),
    missed:
      !!list.nextPageToken ||
      mine.some(({ nextPageToken }) => nextPageToken) ||
      read.some(({ status }) => status === "rejected"),
  };
}

/**
 * 이 사용자가 혼자 쓰는 공간에 연결한 Google 캘린더의 일정을 읽는다. 봇이 쓰는 로그인을 같은 방식으로 쓰고, 만료됐으면
 * 갱신해 저장한다. 조직이 함께 쓰는 연결이나 다른 공간의 연결은 읽지 않는다. 일정은 고치지 않는다. 한 계정이 끊겨도
 * 나머지는 읽고, 다시 로그인해야 하면 앱에 그렇게 표시한다.
 */
export async function readGoogleCalendars(
  prisma: PrismaClient,
  userId: string,
  range: { from: Date; to: Date },
  signal: AbortSignal,
  source: NodeJS.ProcessEnv = process.env,
  network?: RemoteTransportDependencies,
): Promise<GoogleCalendars> {
  const spaces = await runAsSystem("find the person's own spaces", () =>
    prisma.space.findMany({
      where: {
        createdByUser: { id: userId, deactivatedAt: null },
        deletingAt: null,
        pausedAt: null,
        memberships: { some: { userId }, none: { userId: { not: userId } } },
      },
      select: { id: true },
      orderBy: { id: "asc" },
    }),
  );
  const found = new Map<string, () => Promise<GoogleCalendars>>();
  const env = runRuntimeEnvFromProcess(source);
  const secrets = createSecretStore(env.encryptionKey, source);
  const { mcpAllowPrivateEndpoint: allowPrivateEndpoint } = env;
  const clients = new McpOAuthDefaultClientSettings(
    prisma,
    secrets,
    env.mcpOAuthDefaultClients,
    env.mcpOAuthGoogleNarrowScopes,
  );
  const oauth = new McpOAuthBroker(
    prisma,
    secrets,
    network,
    allowPrivateEndpoint,
    undefined,
    clients,
  );
  const sessions = new McpSessions(prisma, secrets, { network, allowPrivateEndpoint }, oauth);
  try {
    await secrets.start();
    for (const { id: spaceId } of spaces) {
      const actor = { spaceId, userId };
      const servers = await runAsTenant(actor, async () =>
        prisma.mcpServer.findMany({
          where: {
            ...(await usableMcpServerIn(prisma, actor)),
            ...actor,
            endpoint: { startsWith: CALENDAR_HOST },
          },
          orderBy: { id: "asc" },
        }),
      );
      const operationId = "personal-google-calendars";
      const context = { ...actor, operationId, traceId: operationId, signal };
      for (const server of servers)
        found.set(server.id, () =>
          runAsTenant(actor, () =>
            sessions
              .withSession(server, context, (session) =>
                readAccount(`${server.id}/${server.revision}`, session, range, signal),
              )
              .catch(async (error) => {
                if (needsMcpReauthorization(error))
                  await sessions.recordHealth(
                    server.id,
                    { status: "error", message: sanitizeConnectorError(error) },
                    { revision: server.revision },
                  );
                return { events: [], missed: true };
              }),
          ),
        );
    }
    const read = await Promise.all([...found.values()].map((account) => account()));
    return {
      events: read.flatMap(({ events }) => events),
      missed: read.some(({ missed }) => missed),
    };
  } finally {
    await sessions.close();
    await secrets.close();
  }
}
