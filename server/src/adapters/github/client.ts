/**
 * GitHub을 읽기만 하는 최소 클라이언트(REST GET과 GraphQL 읽기 질의). 쓰는 요청을 보내는 함수는 없다.
 * - 주소는 api.github.com으로 고정이다(바깥 글이 다른 곳으로 보내게 할 수 없다).
 * - 호출 수는 budget을 함께 쓰는 모든 클라이언트를 합쳐 maxCalls까지, 시간은 클라이언트마다 timeoutMs까지다.
 * - 토큰은 Authorization 헤더로만 보낸다. 오류 메시지에 주소·헤더·응답 원문을 넣지 않는다.
 */

export type GithubFetch = (url: string, init: RequestInit) => Promise<Response>;

/** 사용자·모델에게 보여도 되는 오류(상한, 시간 초과, 오류 응답, 연결 실패). 메시지에 값·토큰이 없다. */
export class GithubError extends Error {}

/** 한 실행에서 함께 세는 호출 수 */
export type GithubBudget = { calls: number; maxCalls: number };

export type GithubClientOptions = {
  token?: string;
  fetch?: GithubFetch;
  budget: GithubBudget;
  timeoutMs: number;
};

export class GithubClient {
  private readonly opts: GithubClientOptions;
  private readonly signal: AbortSignal;

  constructor(opts: GithubClientOptions) {
    this.opts = opts;
    this.signal = AbortSignal.timeout(opts.timeoutMs);
  }

  get authenticated(): boolean {
    return !!this.opts.token;
  }

  /** path는 /repos/... 처럼 /로 시작한다. */
  get<T>(path: string): Promise<T> {
    return this.send<T>(path, { method: 'GET' });
  }

  /** GraphQL 읽기 질의. GitHub은 인증 없는 GraphQL을 받지 않으므로 토큰이 있을 때만 부른다. */
  async graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const r = await this.send<{ data?: T; errors?: unknown }>('/graphql', {
      method: 'POST',
      body: JSON.stringify({ query, variables }),
    });
    if (!r.data || r.errors) throw new GithubError('GitHub GraphQL 답을 읽을 수 없어요.');
    return r.data;
  }

  private async send<T>(path: string, init: RequestInit): Promise<T> {
    const { budget, token } = this.opts;
    if (budget.calls >= budget.maxCalls)
      throw new GithubError(`한 번 실행에서 GitHub 호출은 ${budget.maxCalls}번까지예요.`);
    if (this.signal.aborted) throw timeout();
    budget.calls++;
    const headers: Record<string, string> = {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'my-agent-server',
    };
    if (token) headers.authorization = `Bearer ${token}`;
    let res: Response;
    try {
      res = await (this.opts.fetch ?? fetch)(`https://api.github.com${path}`, {
        ...init,
        headers,
        signal: this.signal,
      });
    } catch {
      throw this.signal.aborted ? timeout() : new GithubError('GitHub에 연결하지 못했어요.');
    }
    if (!res.ok) throw statusError(res, !!token);
    try {
      return (await res.json()) as T;
    } catch {
      throw this.signal.aborted ? timeout() : new GithubError('GitHub 답을 읽을 수 없어요.');
    }
  }
}

const timeout = () => new GithubError('GitHub이 제때 답하지 않았어요.');

function statusError(res: Response, authed: boolean): GithubError {
  const s = res.status;
  const limited = (s === 403 || s === 429) && res.headers.get('x-ratelimit-remaining') === '0';
  if (limited)
    return new GithubError(`GitHub 호출 한도에 닿았어요.${authed ? '' : ' 토큰을 넣으면 한도가 늘어요.'}`);
  if (s === 401) return new GithubError('GitHub 토큰이 맞지 않아요. 토큰을 다시 넣어 주세요.');
  const hint = authed
    ? ' 토큰에 이 저장소 읽기 권한이 있는지 봐 주세요.'
    : ' 비공개 저장소면 GitHub 토큰을 넣어 주세요.';
  if (s === 404) return new GithubError(`저장소나 PR을 찾을 수 없어요.${hint}`);
  return new GithubError(`GitHub이 ${s} 오류로 답했어요.`);
}
