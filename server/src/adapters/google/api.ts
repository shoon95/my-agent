import { AppError } from '../../core/errors.ts';
import type { McpFetch } from '../mcp/client.ts';
import type { OAuthServer } from '../mcp/oauth.ts';

/**
 * Google 계정 로그인과 API(캘린더·Gmail·드라이브) 호출. 주소는 모두 아래 고정 값이고 사용자 입력으로 호스트를 정하지 않는다.
 * 토큰과 Google이 보낸 답 원문은 오류 메시지에 넣지 않는다(상태 코드로만 한국어 안내).
 */

export const CALENDAR_API = 'https://www.googleapis.com/calendar/v3';
export const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me';
export const DRIVE_API = 'https://www.googleapis.com/drive/v3';
export const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';

/**
 * 드라이브 전체 범위(읽기·쓰기). 파일 바꾸기·휴지통으로 옮기기는 이 범위가 있어야 한다.
 * 예전 연결은 drive.readonly·drive.file만 허락받아 찾기·읽기·올리기만 된다.
 */
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';

/** Google 인가 서버. 찾기·동적 등록 없이 이 값을 쓴다(클라이언트는 운영자가 설정). */
export const GOOGLE_OAUTH: OAuthServer = {
  issuer: 'https://accounts.google.com',
  authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenEndpoint: 'https://oauth2.googleapis.com/token',
  revocationEndpoint: 'https://oauth2.googleapis.com/revoke',
  scope: [
    'openid email',
    'https://www.googleapis.com/auth/calendar.events',
    'https://www.googleapis.com/auth/gmail.readonly',
    'https://www.googleapis.com/auth/gmail.compose',
    // 사용자 결정(2026-12-09): 드라이브 전체 읽기, 승인 뒤 기존 파일 고치기·이름 바꾸기·휴지통 옮기기.
    DRIVE_SCOPE,
  ].join(' '),
};

/** 갱신 토큰을 받으려면 offline, 다시 연결할 때도 새 갱신 토큰을 받으려면 consent가 필요하다. */
export const GOOGLE_AUTH_PARAMS = { access_type: 'offline', prompt: 'consent' };

const HOSTS = new Set([
  'accounts.google.com',
  'oauth2.googleapis.com',
  'www.googleapis.com',
  'gmail.googleapis.com',
]);

/**
 * OAuthDeps.check 대신 쓴다. 위 고정 Google 주소(https)만 통과한다.
 * 붙을 곳(address)은 그 이름 그대로다(고정 공개 이름이라 IP를 고정하지 않고, TLS 인증서로 상대를 확인한다).
 */
export async function googleCheck(raw: unknown): Promise<{ url: URL; address: string }> {
  const u = typeof raw === 'string' && URL.canParse(raw) ? new URL(raw) : undefined;
  if (u?.protocol !== 'https:' || !HOSTS.has(u.hostname) || u.port)
    throw new AppError('invalid', 'bad_url', 'Google 주소가 아니에요.');
  return { url: u, address: u.hostname };
}

/** 토큰 응답의 id_token에서 이메일만 읽는다. 토큰 주소에서 TLS로 바로 받은 값이라 서명은 보지 않는다. */
export function emailOf(idToken: string | undefined): string | null {
  try {
    const payload = JSON.parse(Buffer.from(idToken?.split('.')[1] ?? '', 'base64url').toString('utf8'));
    const email = payload?.email;
    return typeof email === 'string' && email.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(email) ? email : null;
  } catch {
    return null;
  }
}

export type GoogleDeps = {
  /** 접근 토큰. fresh면 만료 전이라도 갱신해서 준다(401을 받은 뒤 한 번). */
  token: (fresh: boolean) => Promise<string>;
  fetch?: McpFetch;
  timeoutMs?: number;
  /** 사용자가 허락한 범위(연결에 남긴 값). 모르면 null. 드라이브 바꾸기·지우기는 DRIVE_SCOPE가 있어야 한다. */
  scopes?: readonly string[] | null;
};
export type CalendarDeps = GoogleDeps;

export type GoogleRequest = {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  /** 위 고정 API 주소(CALENDAR_API, GMAIL_API, DRIVE_API 등)로 만든 주소. googleCheck를 통과해야 보낸다. */
  url: string;
  /** 값이 목록이면 같은 이름으로 여러 번 붙인다 */
  query?: Record<string, string | string[]>;
  body?: unknown;
  /** JSON이 아닌 본문(예: 드라이브 multipart 올리기). 있으면 body 대신 그대로 보낸다. */
  rawBody?: { type: string; data: string };
  /** 답을 JSON(기본)으로 풀지, 글 그대로 받을지(드라이브 파일 내용) */
  as?: 'json' | 'text';
  /** 오류 안내에 쓰는 서비스 이름과 상태별 안내 */
  service: { name: string; errors: Record<number, string> };
  /** 받을 답의 최대 글자 수(기본 1,000,000) */
  maxBytes?: number;
};

export type CalendarRequest = {
  method: GoogleRequest['method'];
  /** 기본 캘린더(primary)의 일정 id. 없으면 일정 목록·만들기 주소 */
  eventId?: string;
  query?: Record<string, string>;
  body?: unknown;
};

const TIMEOUT_MS = 15_000;
const MAX_BYTES = 1_000_000;
const fail = (code: string, message: string) => new AppError('unavailable', code, message);

const CALENDAR = {
  name: 'Google 캘린더',
  errors: {
    403: 'Google이 이 요청을 거절했어요(권한이 없거나 사용량 제한). 잠시 뒤 다시 하거나 캘린더 권한을 확인해 주세요.',
    404: '그 일정을 찾지 못했어요. 일정 id를 다시 확인해 주세요.',
    410: '이미 지워진 일정이에요.',
  },
};

/** 상태 코드별 안내(code: google_<상태>). Google이 보낸 글은 옮기지 않는다. */
const statusError = (status: number, service: GoogleRequest['service']) =>
  fail(
    `google_${status}`,
    service.errors[status] ??
      (status === 401
        ? 'Google이 로그인을 받아 주지 않아요. 연결에서 다시 로그인해 주세요.'
        : status === 429
          ? 'Google 사용량 한도에 걸렸어요. 잠시 뒤 다시 해 주세요.'
          : status >= 500
            ? `${service.name} 서버가 지금 답하지 않아요(${status}). 잠시 뒤 다시 해 주세요.`
            : `Google이 요청을 받지 않았어요(${status}). 입력 값을 확인해 주세요.`),
  );

/** 기본 캘린더에 한 번 보낸다. */
export function calendarCall(deps: GoogleDeps, req: CalendarRequest): Promise<unknown> {
  const path = `/calendars/primary/events${req.eventId === undefined ? '' : `/${encodeURIComponent(req.eventId)}`}`;
  return googleCall(deps, { ...req, url: CALENDAR_API + path, service: CALENDAR });
}

/** 고정 Google API 주소에 한 번 보낸다. 401이면 토큰을 갱신해 한 번만 다시 보낸다. 성공하면 JSON(204면 null), as: 'text'면 글. */
export async function googleCall(deps: GoogleDeps, req: GoogleRequest): Promise<unknown> {
  const { url } = await googleCheck(req.url);
  for (const [k, v] of Object.entries(req.query ?? {}))
    for (const x of [v].flat()) url.searchParams.append(k, x);
  let res = await send(deps, url, req, await deps.token(false));
  if (res.status === 401) res = await send(deps, url, req, await deps.token(true));
  if (res.status < 200 || res.status >= 300) throw statusError(res.status, req.service);
  return res.json;
}

async function send(deps: GoogleDeps, url: URL, req: GoogleRequest, token: string) {
  const signal = AbortSignal.timeout(deps.timeoutMs ?? TIMEOUT_MS);
  const text = req.as === 'text';
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    accept: text ? '*/*' : 'application/json',
  };
  const body = req.rawBody ? req.rawBody.data : req.body === undefined ? undefined : JSON.stringify(req.body);
  if (body !== undefined) headers['content-type'] = req.rawBody?.type ?? 'application/json';
  let res: Response;
  try {
    res = await (deps.fetch ?? fetch)(url.href, {
      method: req.method,
      headers,
      body,
      redirect: 'manual',
      signal,
    });
  } catch {
    throw fail('google_unreachable', `${req.service.name}에 연결하지 못했어요. 잠시 뒤 다시 해 주세요.`);
  }
  // 고정 Google 주소의 답이라 다 읽은 뒤 크기를 본다. 실패한 답의 본문은 읽지 않는다.
  let json: unknown = null;
  try {
    const raw = res.ok ? await res.text() : '';
    if (raw.length > (req.maxBytes ?? MAX_BYTES)) throw new Error('too large');
    if (text) json = raw;
    else if (raw) json = JSON.parse(raw);
  } catch {
    throw fail('google_bad_response', `${req.service.name}의 답을 읽을 수 없어요.`);
  } finally {
    if (!res.ok) void res.body?.cancel().catch(() => {});
  }
  return { status: res.status, json };
}
