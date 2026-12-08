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
  auth: { header: string; set: boolean; hint: string | null } | null;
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
  refresh: (token: string, id: number) => request<ToolsResult>(`${path(id)}/refresh`, { method: 'POST', token }),
  /** 준 항목만 바꾼다. auth를 주면 토큰을 바꾼다. 주소는 바꿀 수 없다. */
  update: (token: string, id: number, body: { name?: string; enabled?: boolean; auth?: ConnectionAuth }) =>
    request<{ connection: Connection }>(path(id), { method: 'PATCH', body, token }),
  remove: (token: string, id: number) => request<{ ok: true }>(path(id), { method: 'DELETE', token }),
  /** 봇이 쓸 연결을 통째로 바꾼다. 지금 목록은 봇 응답의 connectionIds에 있다. */
  setBotConnections: (token: string, botId: string, connectionIds: number[]) =>
    request<{ connectionIds: number[] }>(`/v1/bots/${encodeURIComponent(botId)}/connections`, { method: 'PUT', body: { connectionIds }, token }),
};
