/** 서버 주소는 빌드할 때 넣는다(.env의 EXPO_PUBLIC_API_URL). 회원은 주소를 입력하지 않는다. */
export const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://10.0.2.2:8787';

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function request<T>(path: string, init: { method?: string; body?: unknown; token?: string | null } = {}) {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method: init.method ?? 'GET',
      headers: {
        'content-type': 'application/json',
        ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new ApiError(0, 'offline', '서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.');
  }
  const json = (await res.json().catch(() => ({}))) as { error?: { code: string; message: string } } & T;
  if (!res.ok) {
    throw new ApiError(res.status, json.error?.code ?? 'unknown', json.error?.message ?? '요청이 실패했어요.');
  }
  return json as T;
}

