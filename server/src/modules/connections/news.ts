import {
  CALENDAR_API,
  GMAIL_API,
  type GoogleDeps,
  type GoogleRequest,
  googleCall,
} from '../../adapters/google/api.ts';
import { decodeEntities, headerOf, type Part } from '../../adapters/google/gmail.ts';

/**
 * 먼저 말할지 판단할 때 보는 Google 새 소식: since < 시각 <= until 사이에 받은 메일과 새로 생기거나 바뀐 일정.
 * 읽기만 한다(모델을 부르지 않는다). 메일·일정 글은 바깥 글이라 부르는 쪽이 자료 경계 안에 넣는다.
 */
export type OutsideItem = { at: number; line: string };

/** 한 번에 보는 메일·일정 수 */
const MAX_ITEMS = 20;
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
  })) as { messages?: unknown };
  const ids = (Array.isArray(list?.messages) ? list.messages : [])
    .map((m) => (m as { id?: unknown })?.id)
    .filter((id): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(id));
  const items: OutsideItem[] = [];
  for (const id of ids) {
    const m = (await googleCall(deps, {
      method: 'GET',
      url: `${GMAIL_API}/messages/${id}`,
      query: { format: 'metadata', metadataHeaders: ['From', 'Subject'] },
      service: GMAIL,
    })) as { internalDate?: unknown; snippet?: unknown; payload?: Part };
    const at = Number(m?.internalDate);
    if (!inWindow(at, since, until)) continue;
    const from = clip(headerOf(m.payload, 'From'));
    const subject = clip(headerOf(m.payload, 'Subject'));
    const snippet = clip(decodeEntities(typeof m.snippet === 'string' ? m.snippet : ''));
    items.push({ at, line: `메일 받음(${from}): "${subject}" ${snippet}`.trim() });
  }
  return items.sort((a, b) => a.at - b.at);
}

/** 새로 생기거나 바뀌거나 취소된 일정(이미 끝난 일정은 뺀다). 오래된 것부터. */
export async function changedEvents(
  deps: GoogleDeps,
  since: number,
  until: number,
  timeZone: string,
): Promise<OutsideItem[]> {
  const r = (await googleCall(deps, {
    method: 'GET',
    url: `${CALENDAR_API}/calendars/primary/events`,
    query: {
      updatedMin: new Date(since).toISOString(),
      singleEvents: 'true',
      showDeleted: 'true',
      orderBy: 'updated',
      maxResults: String(MAX_ITEMS),
      timeZone,
    },
    service: CALENDAR,
  })) as { items?: unknown };
  const items: OutsideItem[] = [];
  for (const raw of Array.isArray(r?.items) ? r.items : []) {
    const e = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const at = Date.parse(String(e.updated));
    if (!inWindow(at, since, until)) continue;
    const start = when(e.start);
    const end = Date.parse(when(e.end) || '');
    if (e.status !== 'cancelled' && Number.isFinite(end) && end <= until) continue;
    const created = Date.parse(String(e.created));
    const kind =
      e.status === 'cancelled'
        ? '취소됨'
        : Number.isFinite(created) && at - created < 60_000
          ? '새로 생김'
          : '바뀜';
    const place = clip(e.location);
    items.push({
      at,
      line: `일정 ${kind}: "${clip(e.summary) || '(제목 없음)'}" ${start}${place ? ` 장소 ${place}` : ''}`.trim(),
    });
  }
  return items.sort((a, b) => a.at - b.at);
}

function when(t: unknown): string {
  const o = (t && typeof t === 'object' ? t : {}) as { dateTime?: unknown; date?: unknown };
  const v = typeof o.dateTime === 'string' ? o.dateTime : typeof o.date === 'string' ? o.date : '';
  return v.slice(0, 40);
}

/**
 * 한 Google 연결의 새 소식(메일 + 일정). 한쪽이 실패해도(권한 없음 등) 다른 쪽은 돌려준다.
 * 실패는 로그에 까닭 코드만 남긴다(메일·일정 내용과 토큰은 남기지 않는다).
 */
export async function googleNews(
  deps: GoogleDeps,
  since: number,
  until: number,
  timeZone: string,
): Promise<OutsideItem[]> {
  const safe = async (name: string, f: () => Promise<OutsideItem[]>) => {
    try {
      return await f();
    } catch (e) {
      console.warn(`${name} 새 소식을 읽지 못했어요:`, (e as { code?: string }).code ?? (e as Error).name);
      return [];
    }
  };
  const [mail, events] = await Promise.all([
    safe('Gmail', () => newMail(deps, since, until)),
    safe('Google 캘린더', () => changedEvents(deps, since, until, timeZone)),
  ]);
  return [...mail, ...events].sort((a, b) => a.at - b.at);
}
