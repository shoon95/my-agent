import type { Connection } from './api';
import type { FetchProblem } from './form';

/**
 * 로그인(OAuth)으로 연결하기의 순수 규칙: 돌아온 앱 주소 읽기, 결과·오류 문구, 버튼 상태, handle 한 번만 쓰기.
 * handle은 서버가 준 일회용 값이다. 메모리에서만 다루고 기록·저장·화면 표시를 하지 않는다.
 */

/** 로그인이 끝나면 서버가 브라우저를 돌려보내는 앱 주소(서버 connections/routes.ts APP_RETURN_URL과 같다) */
export const OAUTH_RETURN_URL = 'myagent://oauth';

export type OAuthResult = 'authorized' | 'denied' | 'failed' | 'expired';
/** 돌아온 주소의 값. 시간이 지나 서버가 로그인을 찾지 못하면 연결 id가 없다. */
export type OAuthReturn = { connection: number | null; result: OAuthResult; handle: string | null };
/** 로그인 흐름의 끝. cancelled: 로그인 창을 닫아 돌아온 주소가 없다. */
export type OAuthOutcome = 'connected' | 'cancelled' | 'denied' | 'expired' | 'failed';
/** 다음에 할 일: finish를 부르거나, 결과가 정해졌다. */
export type OAuthStep = { finish: { id: number; handle: string } } | { done: OAuthOutcome };

type Params = Record<string, string | string[] | undefined>;
const RESULTS: readonly string[] = ['authorized', 'denied', 'failed', 'expired'];
/** 서버 handle은 32바이트 base64url(43자) */
const HANDLE = /^[A-Za-z0-9_-]{16,128}$/;
/** myagent://oauth?…, myagent:///oauth?…, 앱 안 경로 /oauth?… */
const RETURN_PATH = /^(?:myagent:\/\/\/?|\/)oauth\/?(?:[?#]|$)/i;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** 로그인에서 돌아온 앱 주소인지 */
export const isOAuthReturn = (url: string) => RETURN_PATH.test(url);

/** 화면 경로 값(?connection=&result=&handle=)을 읽는다. 결과가 없거나 모르는 값이면 null */
export function oauthReturnOf(params: Params): OAuthReturn | null {
  const result = one(params.result);
  if (!result || !RESULTS.includes(result)) return null;
  const id = Number(one(params.connection));
  const handle = one(params.handle);
  return {
    connection: Number.isInteger(id) && id > 0 ? id : null,
    result: result as OAuthResult,
    handle: handle && HANDLE.test(handle) ? handle : null,
  };
}

/** 돌아온 주소 전체(myagent://oauth?…)를 읽는다. 다른 주소면 null */
export function parseOAuthReturn(url: string): OAuthReturn | null {
  if (!isOAuthReturn(url)) return null;
  const query = url.split('#')[0].split('?')[1] ?? '';
  const params: Record<string, string> = {};
  for (const part of query.split('&')) {
    const [k, v = ''] = part.split('=');
    try {
      if (k) params[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, ' '));
    } catch {}
  }
  return oauthReturnOf(params);
}

/** 돌아온 값으로 다음 할 일. expectedId를 주면 다른 연결로 돌아온 값은 실패로 본다. */
export function oauthStep(r: OAuthReturn | null, expectedId?: number): OAuthStep {
  if (!r) return { done: 'failed' };
  if (r.result !== 'authorized') return { done: r.result };
  if (r.connection === null || r.handle === null || (expectedId !== undefined && r.connection !== expectedId)) return { done: 'failed' };
  return { finish: { id: r.connection, handle: r.handle } };
}

/** 로그인 창 결과(openAuthSessionAsync)로 다음 할 일. 창을 닫았으면(cancel·dismiss) 앱 링크로 늦게 온 주소를 본다. */
export function sessionStep(res: { type: string; url?: string }, id: number, late: string | null): OAuthStep {
  const url = res.type === 'success' && res.url ? res.url : late;
  return url ? oauthStep(parseOAuthReturn(url), id) : { done: 'cancelled' };
}

export const OAUTH_TEXT: Record<OAuthOutcome, string> = {
  connected: '로그인으로 연결했어요.',
  cancelled: '로그인을 마치지 않았어요. 연결하려면 다시 로그인해 주세요.',
  denied: '서비스에서 로그인을 취소했어요. 연결하려면 다시 로그인해 주세요.',
  expired: '로그인 시간이 지났어요. 다시 로그인해 주세요.',
  failed: '로그인을 마치지 못했어요. 다시 로그인해 주세요.',
};
export const isOAuthOutcome = (v: unknown): v is OAuthOutcome => typeof v === 'string' && Object.hasOwn(OAUTH_TEXT, v);

/** 마무리(finish) 실패를 결과로: 시간이 지났거나 이미 쓴 로그인이면 expired */
export const finishFailure = (code: string): OAuthOutcome => (code === 'oauth_expired' || code === 'oauth_invalid_grant' ? 'expired' : 'failed');

/** 시작·마무리·끊기 실패 코드를 고정 문구로. 서버 문구는 보이지 않는다. */
const ERROR_TEXT: Record<string, string> = {
  public_url_missing: '서버의 공개 주소가 설정되지 않아 로그인할 수 없어요. 서버 운영자가 공개 주소(PUBLIC_URL)를 설정해야 해요.',
  secrets_unavailable: '서버에 로그인 정보를 암호화해 둘 키(SECRETS_KEY)가 없어요. 서버 운영자가 먼저 설정해야 해요.',
  not_found: '없는 연결이에요. 이미 끊었을 수 있어요.',
  oauth_unsupported: '이 서비스는 로그인 연결을 지원하지 않아요. 서비스에서 받은 토큰을 넣어 연결해 주세요.',
  oauth_no_pkce: '이 서비스는 안전한 로그인 방식(PKCE)을 지원하지 않아 로그인으로 연결할 수 없어요.',
  oauth_no_registration: '이 서비스는 앱 자동 등록을 지원하지 않아 로그인으로 연결할 수 없어요. 토큰을 넣어 연결해 주세요.',
  oauth_bad_metadata: '서비스의 로그인 설정을 읽지 못했어요. MCP 서버 주소가 맞는지 확인해 주세요.',
  oauth_register_failed: '서비스가 앱 등록을 받아 주지 않았어요. 잠시 뒤 다시 시도해 주세요.',
  oauth_unreachable: '로그인 서버에 닿지 못했어요. 잠시 뒤 다시 시도해 주세요.',
  oauth_bad_response: '로그인 서버의 답을 읽지 못했어요. 잠시 뒤 다시 시도해 주세요.',
  oauth_token_failed: '로그인 서버가 연결을 받아 주지 않았어요. 다시 로그인해 주세요.',
  oauth_invalid_grant: OAUTH_TEXT.expired,
  oauth_expired: '로그인 시간이 지났거나 이미 마친 로그인이에요. 다시 로그인해 주세요.',
  bad_url: '이 연결의 주소로는 로그인할 수 없어요. 연결을 끊고 맞는 주소로 다시 추가해 주세요.',
  private_address: '집·회사 안 네트워크나 이 기기(localhost) 주소로는 로그인할 수 없어요.',
  offline: '서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.',
};
export const oauthErrorText = (code: string, fallback: string) => (Object.hasOwn(ERROR_TEXT, code) ? ERROR_TEXT[code] : fallback);

/** 연결 화면의 로그인 부분: 상태 글, 로그인 버튼(없으면 null)과 강조 여부, 끊기·토큰 바꾸기를 보일지 */
export type OAuthView = { status: string | null; login: string | null; loginPrimary: boolean; disconnect: boolean; token: boolean };
export function oauthView(c: Pick<Connection, 'oauth'>, problem: FetchProblem | null): OAuthView {
  if (!c.oauth) return { status: null, login: '로그인으로 연결', loginPrimary: problem === 'auth', disconnect: false, token: true };
  const reauth = c.oauth.status === 'reauth_required' || problem === 'reauth';
  return { status: reauth ? '다시 로그인 필요' : '로그인 연결됨', login: reauth ? '다시 로그인' : null, loginPrimary: reauth, disconnect: true, token: false };
}

// --- 메모리에만 두는 상태: 로그인 창이 열려 있는지, 그 사이 앱 링크로 온 주소, 마치는 중·마친 handle

let sessionOpen = false;
let late: string | null = null;
const finishing = new Map<string, Promise<unknown>>();

/** 로그인 창을 열고 닫을 때. 닫으면 그 사이 앱 링크로 온 주소를 꺼내 준다(안드로이드는 창 닫힘이 링크보다 먼저 올 수 있다). */
export const authSession = {
  begin() {
    sessionOpen = true;
    late = null;
  },
  end(): string | null {
    const url = late;
    sessionOpen = false;
    late = null;
    return url;
  },
};

/** 앱 링크(+native-intent)에서: 로그인 창이 열려 있으면 그 창이 받도록 맡겨 두고 true(화면을 열지 않는다). */
export function holdForSession(url: string): boolean {
  if (!sessionOpen || !isOAuthReturn(url)) return false;
  late = url;
  return true;
}

/** 같은 handle로는 한 번만 마친다. 두 번째 호출은 첫 호출의 결과를 같이 기다린다(로그인 창과 앱 링크가 함께 올 수 있다). */
export function finishOnce<T>(handle: string, fn: () => Promise<T>): Promise<T> {
  let p = finishing.get(handle) as Promise<T> | undefined;
  if (!p) {
    p = fn();
    finishing.set(handle, p);
  }
  return p;
}
