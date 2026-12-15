import {
  CALENDAR_API,
  GMAIL_API,
  type GoogleDeps,
  type GoogleRequest,
  googleCall,
} from '../../adapters/google/api.ts';
import { decodeEntities, headerOf, type Part } from '../../adapters/google/gmail.ts';
import type { ToolGrant } from '../../core/tools.ts';
import { toolName } from './kit.ts';

/**
 * 먼저 말할지 판단할 때 보는 Google 새 소식: since < 시각 <= until 사이에 받은 메일과 새로 생기거나 바뀐 일정.
 * 읽기만 한다(모델을 부르지 않는다). 메일·일정 글은 바깥 글이라 부르는 쪽이 자료 경계 안에 넣는다.
 */
export type OutsideItem = { at: number; line: string; timedId?: string };

/** 한 번에 판단에 넘기는 메일·일정 수(가장 최근 것부터). 넘으면 몇 개를 뺐는지 한 줄로 알린다. */
const MAX_ITEMS = 20;
/** 일정 목록을 읽을 쪽 수 상한(한 쪽 250개). 바뀐 순서로 오므라 끝까지 읽어야 최근 변경이 남는다. */
const MAX_PAGES = 20;
/** 같은 반복 일정의 변경이 이보다 많으면 한 줄로 합친다. */
const SERIES_MAX = 3;
/** 반복 일정을 합칠 때도 이 안에 시작하는 회차는 따로 남긴다(가까운 일정의 변화는 알릴 만해서). */
const NEAR_MS = 48 * 60 * 60_000;
const MAX_CHARS = 200;

const GMAIL: GoogleRequest['service'] = { name: 'Gmail', errors: {} };
const CALENDAR: GoogleRequest['service'] = { name: 'Google 캘린더', errors: {} };

const clip = (v: unknown) => {
  const s = (typeof v === 'string' ? v : '').replace(/\s+/g, ' ').trim();
  return [...s].length > MAX_CHARS ? `${[...s].slice(0, MAX_CHARS).join('')}…` : s;
};
const inWindow = (at: number, since: number, until: number) =>
  Number.isFinite(at) && at > since && at <= until;

/** 받은편지함에 새로 온 메일(광고·소셜 분류는 뺀다). 오래된 것부터. */
export async function newMail(deps: GoogleDeps, since: number, until: number): Promise<OutsideItem[]> {
  const list = (await googleCall(deps, {
    method: 'GET',
    url: `${GMAIL_API}/messages`,
    // after:는 초 단위이고 그날 경계가 느슨해서, 받은 때(internalDate)로 다시 거른다.
    query: {
      q: `in:inbox -category:promotions -category:social after:${Math.floor(since / 1000)}`,
      maxResults: String(MAX_ITEMS),
    },
    service: GMAIL,
  })) as { messages?: unknown; nextPageToken?: unknown; resultSizeEstimate?: unknown };
  const ids = (Array.isArray(list?.messages) ? list.messages : [])
    .map((m) => (m as { id?: unknown })?.id)
    .filter((id): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(id));
  const items: OutsideItem[] = [];
  for (const id of ids) {
    let m: { internalDate?: unknown; snippet?: unknown; payload?: Part };
    try {
      m = (await googleCall(deps, {
        method: 'GET',
        url: `${GMAIL_API}/messages/${id}`,
        query: { format: 'metadata', metadataHeaders: ['From', 'Subject'] },
        service: GMAIL,
      })) as typeof m;
    } catch (e) {
      // 목록을 받은 사이 지워진 메일만 건너뛴다. 일시 오류라면 메일 창 전체를 다음에 다시 읽는다.
      const code = (e as { code?: string }).code;
      if (code === 'google_404' || code === 'google_410') continue;
      throw e;
    }
    const at = Number(m?.internalDate);
    if (!inWindow(at, since, until)) continue;
    const from = clip(headerOf(m.payload, 'From'));
    const subject = clip(headerOf(m.payload, 'Subject'));
    const snippet = clip(decodeEntities(typeof m.snippet === 'string' ? m.snippet : ''));
    items.push({ at, line: `메일 받음(${from}): "${subject}" ${snippet}`.trim() });
  }
  items.sort((a, b) => a.at - b.at);
  // 목록은 최근 것부터 MAX_ITEMS통이다. 더 있으면 앞(오래된 쪽)에 몇 통 더 왔는지 한 줄로 남긴다.
  if (typeof list?.nextPageToken === 'string' && items.length) {
    const more = Number(list.resultSizeEstimate) - ids.length;
    items.unshift({
      at: items[0].at - 1,
      line: `메일이 더 왔어요(오래된 ${more > 0 ? `약 ${more}통` : '몇 통'}은 생략)`,
    });
  }
  return items;
}

/** 새로 생기거나 바뀌거나 취소된 일정(이미 끝난 일정은 뺀다). 오래된 것부터. */
export async function changedEvents(
  deps: GoogleDeps,
  since: number,
  until: number,
  timeZone: string,
): Promise<OutsideItem[]> {
  // 바뀐 때가 이른 것부터 오므로 다음 쪽까지 읽어 최근 변경이 빠지지 않게 한다(MAX_PAGES까지).
  const raws: unknown[] = [];
  let pageToken: string | undefined;
  let truncated = false;
  // 종일 일정의 끝 날짜는 캘린더 자신의 시간대로 읽는다(응답의 timeZone, 없으면 회원 시간대).
  let calendarZone = timeZone;
  for (let page = 0; page < MAX_PAGES; page++) {
    const r = (await googleCall(deps, {
      method: 'GET',
      url: `${CALENDAR_API}/calendars/primary/events`,
      query: {
        updatedMin: new Date(since).toISOString(),
        singleEvents: 'true',
        showDeleted: 'true',
        orderBy: 'updated',
        maxResults: '250',
        timeZone,
        ...(pageToken ? { pageToken } : {}),
      },
      service: CALENDAR,
    })) as { items?: unknown; nextPageToken?: unknown; timeZone?: unknown };
    if (page === 0 && typeof r?.timeZone === 'string' && validZone(r.timeZone)) calendarZone = r.timeZone;
    raws.push(...(Array.isArray(r?.items) ? r.items : []));
    pageToken = typeof r?.nextPageToken === 'string' ? r.nextPageToken : undefined;
    if (!pageToken) break;
    truncated = page === MAX_PAGES - 1;
  }
  const items: OutsideItem[] = [];
  // 반복 일정을 한꺼번에 고치면 회차마다 한 건씩 온다. 같은 묶음(recurringEventId)이 SERIES_MAX건을 넘을 때만
  // 가장 최근 것 한 줄로 합친다. 그보다 적으면 회차마다 내용이 다를 수 있어 그대로 둔다.
  const series = new Map<string, (OutsideItem & { startAt: number })[]>();
  for (const raw of raws) {
    const e = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const at = Date.parse(String(e.updated));
    if (!inWindow(at, since, until)) continue;
    const start = when(e.start);
    const end = endAt(e.end, calendarZone);
    if (e.status !== 'cancelled' && Number.isFinite(end) && end <= until) continue;
    const created = Date.parse(String(e.created));
    const kind =
      e.status === 'cancelled'
        ? '취소됨'
        : Number.isFinite(created) && at - created < 60_000
          ? '새로 생김'
          : '바뀜';
    const place = clip(e.location);
    const group = typeof e.recurringEventId === 'string' ? e.recurringEventId : undefined;
    const item = {
      at,
      line: `일정 ${kind}: "${clip(e.summary) || '(제목 없음)'}" ${start}${place ? ` 장소 ${place}` : ''}`.trim(),
    };
    // 취소는 묶음과 따로 늘 한 줄씩 남긴다(장소 변경 등에 묻히지 않게).
    if (group === undefined || e.status === 'cancelled') items.push(item);
    else
      series.set(group, [...(series.get(group) ?? []), { ...item, startAt: endAt(e.start, calendarZone) }]);
  }
  const plain = ({ at, line }: OutsideItem) => ({ at, line });
  for (const list of series.values()) {
    if (list.length <= SERIES_MAX) {
      items.push(...list.map(plain));
      continue;
    }
    const near = list.filter((x) => x.startAt <= until + NEAR_MS);
    const far = list.filter((x) => !(x.startAt <= until + NEAR_MS));
    items.push(...near.map(plain));
    if (far.length) {
      const last = far.reduce((a, b) => (b.at >= a.at ? b : a));
      items.push({ at: last.at, line: `${last.line} (반복 일정, ${far.length}개 회차가 바뀜)` });
    }
  }
  items.sort((a, b) => a.at - b.at);
  // 가장 최근 변경 MAX_ITEMS개만 넘기고, 뺀 수(와 더 읽지 못한 쪽)를 앞에 한 줄로 알린다.
  const kept = items.slice(-MAX_ITEMS);
  const dropped = items.length - kept.length;
  // 다 읽지 못했으면 남긴 일정이 없어도 알린다(빈 결과가 "새 소식 없음"과 같아지지 않게).
  if ((dropped && kept.length) || truncated)
    kept.unshift({
      at: kept.length ? kept[0].at - 1 : until,
      line: `일정이 더 바뀌었어요(${[dropped ? `앞의 ${dropped}건은 생략` : '', truncated ? '더 있음' : ''].filter(Boolean).join(', ')})`,
    });
  return kept;
}

const DAY_MS = 24 * 60 * 60_000;

/** 다가오는 일정을 판단에 넘기는 수(시작이 이른 것부터) */
const MAX_UPCOMING = 30;

/**
 * from <= 시작 < to 인 다가오는 일정(취소된 것은 빼고 시작이 이른 것부터). 앞일을 내다보는 판단 자료다.
 * at은 시작 시각이다(종일 일정은 캘린더 시간대의 그날 0시). 더 있으면 끝에 한 줄로 알린다(at은 마지막 일정, 없으면 from).
 * Google의 timeMin은 끝나는 시각으로 거르므로, 이미 시작해 아직 끝나지 않은 일정은 여기서 뺀다.
 * 다만 오늘의 종일 일정은 0시에 시작했어도 오늘 일정이라 남긴다.
 */
export async function upcomingEvents(
  deps: GoogleDeps,
  from: number,
  to: number,
  timeZone: string,
): Promise<OutsideItem[]> {
  const r = (await googleCall(deps, {
    method: 'GET',
    url: `${CALENDAR_API}/calendars/primary/events`,
    query: {
      timeMin: new Date(from).toISOString(),
      timeMax: new Date(to).toISOString(),
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: String(MAX_UPCOMING),
      timeZone,
    },
    service: CALENDAR,
  })) as { items?: unknown; nextPageToken?: unknown; timeZone?: unknown };
  const calendarZone = typeof r?.timeZone === 'string' && validZone(r.timeZone) ? r.timeZone : timeZone;
  const items: OutsideItem[] = [];
  for (const raw of Array.isArray(r?.items) ? r.items : []) {
    const e = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    if (e.status === 'cancelled') continue;
    const at = endAt(e.start, calendarZone);
    const allDay = typeof (e.start as { date?: unknown } | undefined)?.date === 'string';
    const started = allDay ? at + DAY_MS <= from : at < from;
    if (!Number.isFinite(at) || started || at >= to) continue;
    const place = clip(e.location);
    items.push({
      at,
      ...(!allDay && typeof e.id === 'string' && e.id ? { timedId: e.id } : {}),
      line: `일정 "${clip(e.summary) || '(제목 없음)'}" ${when(e.start)}${place ? ` 장소 ${place}` : ''}`.trim(),
    });
  }
  items.sort((a, b) => a.at - b.at);
  if (typeof r?.nextPageToken === 'string')
    items.push({ at: items.at(-1)?.at ?? from, line: '일정이 더 있어요(뒤쪽은 생략)' });
  return items;
}

function validZone(z: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: z });
    return true;
  } catch {
    return false;
  }
}

/** 일정이 끝나는 때(밀리초). 종일 일정의 end.date는 회원 시간대의 그날 0시다. 모르면 NaN */
function endAt(t: unknown, timeZone: string): number {
  const o = (t && typeof t === 'object' ? t : {}) as { dateTime?: unknown; date?: unknown };
  if (typeof o.dateTime === 'string') return Date.parse(o.dateTime);
  if (typeof o.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.date)) return Number.NaN;
  return zonedMidnight(o.date, timeZone);
}

/** timeZone에서 date(YYYY-MM-DD)가 시작되는 순간 */
export function zonedMidnight(date: string, timeZone: string): number {
  const guess = Date.parse(`${date}T00:00:00Z`);
  const offset = (at: number) => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
        .formatToParts(at)
        .map((x) => [x.type, x.value]),
    );
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - at;
  };
  const first = guess - offset(guess);
  return guess - offset(first);
}

function when(t: unknown): string {
  const o = (t && typeof t === 'object' ? t : {}) as { dateTime?: unknown; date?: unknown };
  const v = typeof o.dateTime === 'string' ? o.dateTime : typeof o.date === 'string' ? o.date : '';
  return v.slice(0, 40);
}

/**
 * 메일과 일정은 연결별로 마지막에 읽은 때가 다를 수 있다.
 * 실패(null)는 새 소식 없음([])과 구분한다. 로그에는 메일·일정 내용과 토큰을 남기지 않는다.
 */
export async function googleNews(
  deps: GoogleDeps | undefined,
  sinceFor: (source: string) => number,
  until: number,
  timeZone: string,
  allow: { mail: boolean; calendar: boolean },
  connectionId: number,
  newsSince = 0,
) {
  const read = async (
    service: string,
    get: (google: GoogleDeps, since: number) => Promise<OutsideItem[]>,
  ) => {
    const source = newsSince ? `${connectionId}:${newsSince}:${service}` : `${connectionId}:${service}`;
    try {
      return { source, items: deps ? await get(deps, Math.max(newsSince, sinceFor(source))) : null };
    } catch (e) {
      console.warn(
        `Google ${service} 새 소식을 읽지 못했어요:`,
        (e as { code?: string }).code ?? (e as Error).name,
      );
      return { source, items: null };
    }
  };
  const reads = [];
  if (allow.mail) reads.push(read('mail', (google, since) => newMail(google, since, until)));
  if (allow.calendar)
    reads.push(read('calendar', (google, since) => changedEvents(google, since, until, timeZone)));
  return Promise.all(reads);
}

/**
 * 봇 설정에 따라 자동으로 읽을 서비스. 그 서비스의 읽기 도구를 매번 승인(ask)이나 막기(block)로 둔 봇이면
 * 예약이 승인 없이 읽지 않는다. 설정에 없으면 기본 단계(읽기는 review)라 읽는다.
 */
export function autoRead(
  grants: readonly ToolGrant[],
  connectionId: number,
): { mail: boolean; calendar: boolean } {
  const free = (tool: string) => {
    const level = grants.find((g) => g.name === toolName(connectionId, tool))?.level;
    return level !== 'ask' && level !== 'block';
  };
  return { mail: free('gmail_search'), calendar: free('calendar_list_events') };
}
