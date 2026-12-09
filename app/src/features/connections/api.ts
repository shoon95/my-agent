import { request } from '@/shared/api/client';

/** server/src/adapters/mcp/client.ts의 McpTool. 힌트는 바깥 서버가 밝힌 값이라 믿을 수 있는 값은 아니다. */
export type McpTool = { name: string; description: string; readOnlyHint?: boolean; destructiveHint?: boolean };

/** server/src/modules/connections/store.ts의 Connection. 토큰 값은 오지 않고 설정 여부와 끝 몇 자(hint)만 온다. */
export type Connection = {
  id: number;
  kind: 'mcp_http' | 'google';
  name: string;
  url: string;
  enabled: boolean;
  /** 토큰으로 붙인 연결. 로그인 연결이면 null */
  auth: { header: string; set: boolean; hint: string | null } | null;
  /**
   * 로그인(OAuth)으로 붙인 연결. reauth_required면 갱신이 거절돼 다시 로그인해야 한다.
   * account: Google 연결이면 로그인한 계정 이메일. scopes: 허락받은 범위(나중 서버). 예전 서버는 둘 다 보내지 않는다.
   */
  oauth: { status: 'connected' | 'reauth_required'; expiresAt: number | null; account?: string | null; scopes?: string[] | null } | null;
  /** 마지막으로 받은 도구 목록(아직 못 받았으면 null) */
  tools: McpTool[] | null;
  toolsFetchedAt: number | null;
  createdAt: number;
  updatedAt: number;
};

/** 만들기·다시 받기 응답. 도구 목록을 받지 못해도 연결은 남고 toolsError에 까닭이 있다. */
export type ToolsResult = { connection: Connection; toolsError: { code: string; message: string } | null };

/** header를 빼면 서버가 Authorization으로 둔다. */
export type ConnectionAuth = { header?: string; token: string };
export type ConnectionInput = { name: string; url: string; auth?: ConnectionAuth };

const path = (id: number) => `/v1/connections/${id}`;

export const connectionsApi = {
  list: (token: string) => request<{ connections: Connection[] }>('/v1/connections', { token }),
  /** 오류: 400 bad_connection·bad_url·private_address, 409 too_many_connections, 503 secrets_unavailable(토큰을 줬는데 서버 키 없음) */
  create: (token: string, body: ConnectionInput) => request<ToolsResult>('/v1/connections', { method: 'POST', body, token }),
  /** 새 Google 연결. 이어서 oauthStart로 Google 계정에 로그인한다. 오류: 503 google_unavailable(서버에 Google 설정 없음), 409 too_many_connections, 400 bad_connection */
  createGoogle: (token: string, body: { name?: string } = {}) => request<ToolsResult>('/v1/connections/google', { method: 'POST', body, token }),
  refresh: (token: string, id: number) => request<ToolsResult>(`${path(id)}/refresh`, { method: 'POST', token }),
  /** 준 항목만 바꾼다. auth를 주면 토큰을 바꾼다. 주소는 바꿀 수 없다. */
  update: (token: string, id: number, body: { name?: string; enabled?: boolean; auth?: ConnectionAuth }) =>
    request<{ connection: Connection }>(path(id), { method: 'PATCH', body, token }),
  /**
   * 로그인 시작 → 브라우저로 열 주소. 오류: 503 public_url_missing·secrets_unavailable, 404,
   * 400 oauth_unsupported·oauth_no_pkce·oauth_no_registration·oauth_bad_metadata·oauth_register_failed·oauth_unreachable·bad_url·private_address
   */
  oauthStart: (token: string, id: number) => request<{ authorizeUrl: string }>(`${path(id)}/oauth/start`, { method: 'POST', token }),
  /** 돌아온 일회용 handle로 로그인을 마친다. 오류: 400 oauth_expired(만료·이미 씀) */
  oauthFinish: (token: string, id: number, handle: string) =>
    request<ToolsResult>(`${path(id)}/oauth/finish`, { method: 'POST', body: { handle }, token }),
  /** 로그인 연결 끊기(서비스에 토큰 폐기도 알린다). 연결 자체는 남는다. */
  oauthDisconnect: (token: string, id: number) => request<{ connection: Connection }>(`${path(id)}/oauth`, { method: 'DELETE', token }),
  remove: (token: string, id: number) => request<{ ok: true }>(path(id), { method: 'DELETE', token }),
  /** 봇이 쓸 연결을 통째로 바꾼다. 지금 목록은 봇 응답의 connectionIds에 있다. */
  setBotConnections: (token: string, botId: string, connectionIds: number[]) =>
    request<{ connectionIds: number[] }>(`/v1/bots/${encodeURIComponent(botId)}/connections`, { method: 'PUT', body: { connectionIds }, token }),
};
