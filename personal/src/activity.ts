import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { existsSync } from "node:fs";
import type { QuietHours } from "@rakazo/contracts";
import type { Store } from "./store";
import { type Cell, openCells, runInCore } from "./core-text";
import { wake } from "./settings";

const execute = promisify(execFile);
export const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
// The core names its runs with cuids, not UUIDs.
const runId = /^[0-9a-z-]{20,40}$/i;
export type Activity = {
  messages: {
    bot: string;
    room: string;
    role: string;
    text: string;
    at: number;
    routine: boolean;
  }[];
  runs: {
    id: string;
    bot: string;
    status: string;
    at: number;
    /** 본체가 글을 풀지 못했으면 null이다. */
    title: string | null;
    thread: string;
    botId: string;
    groupId: string | null;
    spaceId: string;
    kind: string;
  }[];
  memory: { content: string }[];
};
// 본체가 마지막으로 썼을 때 실패한 앱. signedOut은 다시 로그인해야만 풀리는 상태다.
export type BrokenApp = { id: string; name: string; signedOut: boolean };
/** 본체에서 정한 방해 금지 시간. 시각은 사용자의 시간대로 센다. */
export type QuietSetting = QuietHours & { timezone: string | null };
type Quiet = { quiet: QuietSetting | null; timezone: string | null };
type Core = Activity & {
  broken: BrokenApp[];
  upcoming?: Upcoming[];
  /** 겹치지는 않지만 앞이나 뒤의 일정과 가까운 일정. upcoming에 있는 것은 빠지고, 둘을 합쳐 upcomingLimit까지 본다. */
  nearby?: Upcoming[];
  /** 방금 시작한 일정. 승인한 회의에 들어가기 직전에 그대로 있는지 본다. 읽는 사이에 빠지지 않게 joinGrace보다 1분 더 본다. */
  started?: Upcoming[];
  /** 봇의 일이 시작되거나 멈추거나 끝나면 달라지는 번호. 일이 없으면 null이다. */
  runsMark?: string | null;
  /** 읽을 구글 캘린더 연결. 해제하거나 다른 계정으로 바꾸면 값이 달라진다. */
  google?: string[];
} & Quiet;
// 본체는 이유를 문장으로만 남긴다.
export const signedOutMessage = "MCP authorization expired.";
/** 약속이 시작되기 이만큼 전부터 관련된 글을 알린다. */
export const prepLead = 30 * 60_000;
/** 승인한 회의에 들어가려고 시작한 뒤 이만큼까지 기다린다. */
export const joinGrace = 5 * 60_000;
/** 이만큼 앞까지 시간이 겹치거나 가까운 일정을 찾는다. */
const overlapLead = 7 * 24 * 60 * 60_000;
/** 두 일정의 사이가 이보다 길면 옮겨 갈 시간이 넉넉하다고 본다. */
export const nearGap = 3 * 60 * 60_000;
/** 한 번에 보는 일정의 수. 더 있는지 알려고 하나를 더 읽는다. */
export const upcomingLimit = 60;
/**
 * 곧 시작하거나 다른 일정과 시간이 겹치거나 가까운 본체 달력의 일정. values는 본체 기록의 JSON이고, 풀지 못했으면 null이다.
 * titleFields는 이름을 찾을 칸이고, 본체 달력(recordDisplayTitle)과 차례가 같다. placeIsText가 false면 location 칸을
 * 장소가 아닌 다른 것으로 쓰는 표다(본체의 locationIsPlace).
 */
export type Upcoming = {
  id: string;
  at: number;
  end: number | null;
  titleFields: string[];
  placeIsText: boolean;
  values: string | null;
};
const blank = (): Activity => ({ messages: [], runs: [], memory: [] });
const cache = new WeakMap<Store, { snapshot: Activity; at: number }>();
export function activity(db: Store, now = Date.now()) {
  const entry = cache.get(db);
  return entry && now - entry.at < 120000 ? entry.snapshot : blank();
}
export function acceptActivity(
  db: Store,
  core: Partial<Activity> | null,
  now = Date.now(),
) {
  const { messages = [], runs = [], memory = [] } = core ?? {};
  const snapshot = { messages, runs, memory };
  const before = cache.get(db)?.snapshot;
  cache.set(db, { snapshot, at: now });
  const changed = JSON.stringify(before) !== JSON.stringify(snapshot);
  if (changed && before) wake(db, now);
  return changed;
}
/** 본체 DB에 읽기만 하는 SQL을 보낸다. 셸은 거치지 않는다. */
async function askCore(cwd: string, sql: string) {
  const command = `compose exec -T postgres psql -XqAt -v ON_ERROR_STOP=1 -U rakazo -d rakazo -c`;
  const { stdout } = await execute("docker", [...command.split(" "), sql], {
    cwd,
    timeout: 6000,
    maxBuffer: 30000000,
  });
  return JSON.parse(stdout.trim());
}

/** 다른 회원이 없는, 본인이 만든 공간(s)과 그 주인(u). */
const aloneIn = (account: string) =>
  `from spaces s join "user" u on u.id=s."createdByUserId" where u.id='${account}' and u."deactivatedAt" is null
 and s."deletingAt" is null and s."pausedAt" is null
 and exists(select 1 from space_members m where m."spaceId"=s.id and m."userId"=u.id)
 and not exists(select 1 from space_members m where m."spaceId"=s.id and m."userId"<>u.id)`;

/** 주인이 앱의 1:1 대화에 직접 쓴 글로 지금 도는, 본인 봇의 실행. bot으로 봇을 더 좁힌다. */
const askedRun = (run: string, bot = "TRUE") =>
  `exists(select 1 from runs r join bots b on b.id=r."botId"
 join threads t on t.id=r."threadId" where r.id='${run}' and r."userId"=u.id and r."spaceId"=s.id
 and r.status='running' and r.trigger='user'
 and exists(select 1 from messages src where src.id=r."sourceMessageId" and src."threadId"=t.id and src."authorUserId"=u.id and src.role='user') and b."userId"=u.id and b."archivedAt" is null
 and ${bot}
 and t."groupId" is null and t."externalConversationId" is null and t."memberBotId" is null and t."sideChatOfMessageId" is null
 and t."userId"=u.id and (t."memberUserId" is null or t."memberUserId"=u.id) and r."delegatedFromRunId" is null)`;

/** 이 실행이 주인의 어느 봇에게든 직접 부탁한 것인지. 메일 연결은 내 비서가 아닌 봇도 할 수 있다. */
export async function askedByOwner(root: string, account: string, run: string) {
  const cwd = join(root, "..", "rakazo-core");
  if (!uuid.test(account) || !runId.test(run)) return false;
  if (!existsSync(join(cwd, "compose.yaml"))) return false;
  const sql = `BEGIN READ ONLY; SET LOCAL statement_timeout = '2500ms';
 select to_json(exists(select 1 ${aloneIn(account)} and ${askedRun(run)})) as asked;
 ROLLBACK;`;
  return (await askCore(cwd, sql)) === true;
}

/**
 * 혼자 쓰는 공간의 대화와 앱 상태를 읽는다. 그런 공간이 없으면 계정 설정인 방해 금지 시간과 시간대만 준다.
 * run을 주면 그 실행이 읽어도 되는지도 보고, 안 되면 null이다.
 */
export async function readCore(
  root: string,
  code: string,
  account: string,
  run: string,
): Promise<Core | null>;
export async function readCore(
  root: string,
  code: string,
  account: string,
  run?: undefined,
  timeout?: number,
): Promise<(Partial<Core> & Quiet) | null>;
export async function readCore(
  root: string,
  code: string,
  account: string,
  run?: string,
  // 본체는 실행의 자료를 4.5초까지 기다린다(personal-context.ts). 늦으면 새 글만 빼고 답한다.
  timeout = run === undefined ? 20000 : 2500,
) {
  if (!uuid.test(account) || (run !== undefined && !runId.test(run)))
    return null;
  const cwd = join(root, "..", "rakazo-core");
  if (!existsSync(join(cwd, "compose.yaml"))) return null;
  // The shell is never involved. Only checked ids are substituted into this fixed read.
  // The run's bot is the one the person chose, or else Chief, as the core's chosenMainBotId decides.
  // to_jsonb reads an older core, whose user table has no mainBotId or quiet hours, as nothing chosen.
  const guard =
    run === undefined
      ? "TRUE"
      : askedRun(
          run,
          `b.id=coalesce((select c.id from bots c where c.id=to_jsonb(u)->>'mainBotId' and c."archivedAt" is null
 and exists(select 1 from space_members m where m."spaceId"=c."spaceId" and m."userId"=u.id
 and (m.role='owner' or c.access='space' or c."userId"=u.id or exists(select 1 from bot_members v where v."botId"=c.id and v."userId"=u.id)))), case when b.name='Chief' then b.id end)`,
        );
  // Text is stored encrypted or, in an older row, plain. A cut ciphertext does not open.
  const cell = (
    table: Cell["table"],
    row: string,
    owner: string,
    value: string,
  ) =>
    `json_build_object('table','${table}','rowId',${row}.id,'owner',${row}."${owner}",'space',${row}."spaceId",'value',left(${value},500000)) cell`;
  const block = `coalesce(block->>'$sealed',json_build_object('text',left(block->>'text',800),'shared',coalesce(block->>'shared'='true',false))::text)`;
  const quiet = `'quiet',(select row_to_json(quiet) from quiet),'timezone',(select to_jsonb(u)->>'timezone' from "user" u where u.id='${account}')`;
  const otherwise =
    run === undefined ? `json_build_object(${quiet})` : "'null'::json";
  const now = Date.now();
  const time = (ms: number) => `to_timestamp(${ms}/1000.0) at time zone 'UTC'`;
  const events = (which: string) =>
    `coalesce((select json_agg(to_jsonb(e)-'pressing' order by e.at,e.id) from events e where ${which}),'[]')`;
  // 도는 일들과 마지막에 끝난 일로 만든다. 임대를 늘리는 것처럼 상태가 그대로인 변화에는 같다. 기다리는 일은 답을
  // 받고 또 물을 수 있어 마지막 글의 차례도 넣는다. 폰의 목록이 빼는 일(도우미, 임시 대화)도 넣는다. 폰은 한 번 더
  // 확인할 뿐이지만, 빠뜨리면 알리지 못한다.
  const mark = `(select md5(string_agg(r.id||case when r.status in ('queued','leased','running') then ''
 when r.status in ('completed','failed') then r.status
 else concat(r.status,(select max(m.seq) from messages m where m."runId"=r.id)) end,',' order by r.id))::uuid
 from runs r join private p on p.id=r."spaceId" where r.status in ('queued','leased','running','waiting_input','waiting_takeover')
 or r.id=(select f.id from runs f join private p on p.id=f."spaceId" where f.status in ('completed','failed')
 order by f."completedAt" desc nulls last,f.id limit 1))`;
  // 본체의 usableMcpServerIn처럼 조직과 공간이 막은 연결은 뺀다. 먼저 읽어 둔 일정도 막은 때부터 쓰지 않는다.
  const google = `coalesce((select json_agg(c.id||'/'||c.revision) from mcp_servers c join private p on p.id=c."spaceId"
 where c."userId"=p.uid and c.enabled and c.endpoint like 'https://calendarmcp.googleapis.com/%'
 and exists(select 1 from spaces s join organization o on o.id=s."organizationId" join member m on m."organizationId"=o.id
 where s.id=p.id and m."userId"=p.uid and o."allowPersonalMcp" and (c."installId" is null or o."allowPersonalPlugins"))
 and not exists(select 1 from space_policies y where y."spaceId"=p.id and y."restrictTools"
 and not y."allowedTools" && array['mcp:'||c.id,'capability:'||c."installId"])),'[]')`;
  const soon =
    run === undefined
      ? `'upcoming',${events("e.pressing")},'nearby',${events("not e.pressing")},'started',coalesce((select json_agg(s order by s.at,s.id) from started s),'[]'),'runsMark',${mark},'google',${google},`
      : "";
  const columns = `e.id,floor(extract(epoch from e."startsAt")*1000) as at,floor(extract(epoch from e."endsAt")*1000) as "end",
 to_json(array(select f->>'id' from jsonb_array_elements(e.fields) f where f->>'primary'='true' limit 1) || array['title','name']
 || array(select f->>'id' from jsonb_array_elements(e.fields) f where f->>'type'='text')) as "titleFields",
 not exists(select 1 from jsonb_array_elements(e.fields) f where f->>'id'='location' and f->>'type'<>'text') as "placeIsText",
 ${cell("collection_records", "e", "collectionId", `coalesce(e."values"->>'$sealed',e."values"::text)`)}`;
  const timed = `from collection_records e join private p on p.id=e."spaceId" join collections c on c.id=e."collectionId"
 where not e."allDay" and e."archivedAt" is null and c."archivedAt" is null and (c."memberUserId" is null or c."memberUserId"=p.uid)`;
  const gap = `interval '${nearGap / 60_000} minutes'`;
  const sql = `BEGIN READ ONLY; SET LOCAL statement_timeout = '2500ms';
 WITH private AS (
 select s.id, u.id uid ${aloneIn(account)}
 and ${guard}
 ), allowed AS (
 select t.id,t."spaceId",t."groupId",p.uid,g.name as grp,b.name from threads t join private p on t."spaceId"=p.id
 left join bots b on b.id=t."botId" left join chat_groups g on g.id=t."groupId"
 where t."userId"=p.uid and t."externalConversationId" is null and (t."memberUserId" is null or t."memberUserId"=p.uid)
 -- 도우미는 숨은 대화에서 따로 일한다. 시작 카드가 곁가지나 바깥 메신저 대화에 있거나, 카드가 지워져 어디서 시작했는지 모르면 읽지 않는다.
 and (t."helperBotId" is null or exists(select 1 from runs h join messages c on c.id=h."sourceMessageId" join threads o on o.id=c."threadId"
 where h."threadId"=t.id and h.trigger='helper' and o."helperBotId" is null and o."sideChatOfMessageId" is null and o."externalConversationId" is null))
 and b."archivedAt" is null and g."archivedAt" is null and t."sideChatOfMessageId" is null
 ), recent as (
 -- 암호문은 길어서 고른 글만 옮긴다.
 select bot,room,role,at,routine,${cell("messages", "m", "threadId", block)} from (
 select left(coalesce(b.name,a.name,''),60) as bot,left(coalesce(a.grp,''),60) room, m.role, m.id,m."threadId",a."spaceId",block, floor(extract(epoch from m."createdAt")*1000) as at,
 coalesce(r.trigger='routine',false) routine
 from allowed a join messages m on m."threadId"=a.id left join bots b on b.id=m."botId" left join runs r on r.id=m."runId"
 cross join lateral jsonb_array_elements(m.blocks::jsonb) block
 where m."createdAt">now()-interval '7 days' and block->>'kind'='text' and m.role in ('user','bot')
 and (r.status is null or r.status!='cancelled')
 and (m."authorUserId" is null or m."authorUserId"=a.uid)
 order by m."createdAt" desc,m.seq desc limit 32) m
 ), work as (
 select r.id,r."botId",a."groupId",r."spaceId",r."threadId" thread,left(coalesce(b.name,a.name,''),60) bot,r.status, r.trigger kind,
 floor(extract(epoch from r."updatedAt")*1000) as at, ${cell("tasks", "k", "threadId", "k.prompt")}
 from runs r join allowed a on r."threadId"=a.id join bots b on b.id=r."botId" left join tasks k on k.id=r."taskId"
 where r."userId"=a.uid and r.status not in ('cancelled','queued','leased','running')
 and (r."updatedAt">now()-interval '7 days' or r.status in ('waiting_input','waiting_takeover'))
 order by (r.status in ('waiting_input','waiting_takeover')) desc,r."updatedAt" desc limit 18
 ), memories as (
 select ${cell("memory_documents", "d", "userId", "d.content")} from memory_documents d join private p on p.id=d."spaceId"
 where d."userId"=p.uid and d.scope in ('user','bot') order by d."updatedAt" desc limit 6
 ), events as (
 -- 시각은 암호화되지 않아, 곧 시작하거나 다른 일정과 겹치거나 가까운 일정의 글만 옮긴다. 시작한 차례로 한 번 훑어, 앞에서
 -- 가장 늦게 끝나는 것이나 바로 다음 것과 견준다. 가까운 것은 곧 시작하거나 겹치는 것(pressing)을 담고 남은 자리에만 담는다.
 select e.pressing,${columns}
 from (select e.*,(e."startsAt"<=${time(now + prepLead)} or e."startsAt"<e.before or e.after<e."endsAt") is true as pressing
 from (select e.*,c.fields,max(e."endsAt") over (w rows between unbounded preceding and 1 preceding) as before,
 lead(e."startsAt") over w as after
 ${timed} and e."startsAt">${time(now)} and e."startsAt"<=${time(now + overlapLead)}
 window w as (order by e."startsAt",e."endsAt" desc nulls last)) e
 where e."startsAt"<=${time(now + prepLead)} or e."startsAt"<=e.before+${gap} or e.after<=e."endsAt"+${gap}
 order by pressing desc,e."startsAt",e.id limit ${upcomingLimit + 1}) e
 ), started as (
 select ${columns} from (select e.*,c.fields ${timed}
 and e."startsAt">${time(now - joinGrace - 60_000)} and e."startsAt"<=${time(now)} order by e."startsAt",e.id limit ${upcomingLimit}) e
 ), broken as (
 select c.id,left(c.name,60) as name,coalesce(c."healthMessage" like '${signedOutMessage}%',false) as "signedOut"
 from mcp_servers c join private p on p.id=c."spaceId"
 where c."userId"=p.uid and c.enabled and c."healthStatus"='error'
 -- 기본 제공 앱은 본체가 로그인이 끝난 것만 이렇게 적는다. 계정 번호가 없는 것은 연결을 시작하다 실패한 것이다.
 union all select c.id,left(c."displayName",60),true from connections c join private p on p.id=c."spaceId"
 where c."userId"=p.uid and c.status='error' and c."providerRef" is not null
 ), quiet as (
 select (v->>'quietHoursStart')::int as start,(v->>'quietHoursEnd')::int as "end",v->>'timezone' as timezone
 from (select to_jsonb(u) v from "user" u where u.id='${account}') u where v->>'quietHoursStart' is not null and v->>'quietHoursEnd' is not null
 )
 select case when exists(select 1 from private) then json_build_object('messages',coalesce((select json_agg(recent) from recent),'[]'),
 'runs',coalesce((select json_agg(work) from work),'[]'),'memory',coalesce((select json_agg(memories) from memories),'[]'),
 'broken',coalesce((select json_agg(broken) from broken),'[]'),${soon}${quiet}) else ${otherwise} end;
 ROLLBACK;`;
  const core = await askCore(cwd, sql);
  if (!core) return null;
  type Row = { cell: Cell };
  const {
    messages = [],
    runs = [],
    memory = [],
    upcoming = [],
    nearby = [],
    started = [],
  }: Record<string, Row[]> = core;
  const rows = [
    ...messages,
    ...runs,
    ...memory,
    ...upcoming,
    ...nearby,
    ...started,
  ];
  const cells = rows.map((row) => row.cell);
  const text = await openCells(cwd, code, account, cells, timeout);
  if (!core.messages) return core;
  const show = (rows: Row[], field: string): Record<string, unknown>[] =>
    rows.map(({ cell, ...row }) => ({ ...row, [field]: text(cell) }));
  return {
    ...core,
    messages: show(messages, "text").filter((m) => m.text !== null),
    runs: show(runs, "title"),
    memory: show(memory, "content").filter((m) => m.content !== null),
    upcoming: show(upcoming, "values"),
    nearby: show(nearby, "values"),
    started: show(started, "values"),
  };
}

/** 본체 달력의 일정이나 회의. at은 시작한 때, end는 정해 뒀으면 끝나는 때다. */
export type CalendarEntry = {
  title: string;
  at: number;
  end: number | null;
  allDay: boolean;
  /** 본체가 이름을 저장하지 않는 회의. 제목은 "회의"다. */
  unnamed?: true;
};
// 본체의 시험도 이 파일을 부른다. 거기에는 개인 비서의 패키지(zod)가 없다.
const isEntry = (value: Partial<CalendarEntry> | null) =>
  typeof value?.title === "string" &&
  typeof value.at === "number" &&
  (value.end === null || typeof value.end === "number") &&
  typeof value.allDay === "boolean";
export type Calendar = (from: number, to: number) => Promise<CalendarEntry[]>;

/**
 * 혼자 쓰는 공간의 달력. 제목이 암호화돼 있어 SQL이 아니라 본체 api 컨테이너의 고정 코드로 읽는다.
 * 읽지 못했거나 그 코드가 부르는 함수가 없는 옛 본체면 빈 목록이다.
 */
export function readCalendar(
  root: string,
  code: string,
  account: string,
): Calendar {
  return async (from, to) => {
    const cwd = join(root, "..", "rakazo-core");
    if (!uuid.test(account) || !existsSync(join(cwd, "compose.yaml")))
      return [];
    try {
      const { stdout } = await runInCore(
        cwd,
        join(code, "ops/today-calendar.mjs"),
        [account, String(from), String(to)],
        { timeout: 30000, maxBuffer: 200000 },
      );
      const entries: CalendarEntry[] = JSON.parse(stdout);
      if (!entries.every(isEntry)) throw new Error("unexpected calendar");
      return entries;
    } catch {
      // 오류에 일정 제목이 섞일 수 있어 내용은 남기지 않는다.
      console.warn("private calendar unavailable");
      return [];
    }
  };
}
