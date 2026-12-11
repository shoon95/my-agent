import { request } from '@/shared/api/client';

/** pending: 답 기다림 → answered: 서버가 넣는 중 → succeeded·failed. 또는 pending → denied·expired. */
export type LoginRequestStatus = 'pending' | 'answered' | 'succeeded' | 'failed' | 'denied' | 'expired';

/** 카드가 그릴 칸. label은 페이지의 칸 이름(server/src/modules/logins/service.ts의 LoginField) */
export type LoginField = { name: 'username' | 'password' | 'code'; label: string };

/** session: 로그인 상태(쿠키)만 남긴다. password: 아이디·비밀번호도 서버에 봉인해 둔다. */
export type SaveMode = 'session' | 'password';

/** 봇 브라우저의 로그인·인증 코드 요청 한 건. 값은 없다(server/src/modules/logins/service.ts의 LoginRequest). */
export type LoginRequest = {
  id: number;
  runId: number | null;
  botId: string;
  kind: 'login' | 'code';
  /** 값을 넣을 사이트(scheme+host+port). 사용자가 사이트를 확인하는 기준이다. */
  origin: string;
  /** origin의 호스트 */
  site: string;
  /** 요청할 때 페이지 제목. 페이지가 정한 글이라 참고로만 보인다. */
  title: string;
  fields: LoginField[];
  status: LoginRequestStatus;
  /** 이 봇·사이트의 연속 실패 횟수와 멈춤 여부 */
  failures: number;
  blocked: boolean;
  createdAt: number;
  expiresAt: number;
  decidedAt: number | null;
};

/** 봇·사이트의 로그인 상태(server/src/modules/logins/service.ts의 SavedLogin). login_blocked 이벤트에 실린다. */
export type SavedLogin = {
  id: number;
  botId: string;
  origin: string;
  site: string;
  save: 'none' | SaveMode;
  failures: number;
  blocked: boolean;
  lastUsedAt: number | null;
  createdAt: number;
  updatedAt: number;
};

/** 연속 실패 상한(server/src/modules/logins/service.ts의 MAX_LOGIN_FAILURES). 닿으면 서버가 멈춘다. */
export const MAX_LOGIN_FAILURES = 3;

/** 요청에 보내는 값. 로그인은 아이디·비밀번호·저장 방식, 인증 코드는 코드 하나. */
export type LoginAnswer = { username: string; password: string; save: SaveMode } | { code: string };

export const loginsApi = {
  list: (token: string, opts: { status?: LoginRequestStatus; limit?: number } = {}) => {
    const q = new URLSearchParams();
    if (opts.status) q.set('status', opts.status);
    if (opts.limit) q.set('limit', String(opts.limit));
    return request<{ requests: LoginRequest[] }>(`/v1/logins/requests?${q}`, { token });
  },
  /**
   * 값을 보낸다. 응답은 answered 상태이고 결과(succeeded·failed)는 login_request 이벤트로 온다.
   * 오류: 400 bad_login·bad_code·bad_save, 409 already_decided, 503 secrets_unavailable(비밀번호 저장 키 없음)
   */
  answer: (token: string, id: number, body: LoginAnswer) =>
    request<{ request: LoginRequest }>(`/v1/logins/requests/${id}`, { method: 'POST', body, token }),
  /** 거절. 이미 정해졌으면 409(already_decided) */
  deny: (token: string, id: number) =>
    request<{ request: LoginRequest }>(`/v1/logins/requests/${id}/deny`, { method: 'POST', token }),
  /** 봇·사이트별 저장 로그인(server/src/modules/logins/routes.ts의 GET /v1/logins). 최근에 바뀐 것부터, 값은 없다. */
  saved: (token: string) => request<{ logins: SavedLogin[] }>('/v1/logins', { token }),
  /** 저장 로그인의 사용 기록: 그 봇·사이트의 로그인·인증 코드 요청(최근 것부터, 값 없음) */
  history: (token: string, id: number, limit = 50) => request<{ requests: LoginRequest[] }>(`/v1/logins/${id}/requests?limit=${limit}`, { token }),
  /** 지운다: 봉인한 값, 연속 실패(멈춤 풀림), 그 봇 브라우저의 그 사이트 쿠키. 없으면 404 not_found */
  remove: (token: string, id: number) => request<{ ok: true }>(`/v1/logins/${id}`, { method: 'DELETE', token }),
};
