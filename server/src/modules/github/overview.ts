/**
 * 열린 PR을 GitHub에서 읽어 코드로 나눈다. 모델은 나눈 결과(글)만 받아 정리한다.
 *
 * 나누는 기준(classify):
 * - 기다리는 중: 초안(draft)이다.
 * - 확인할 곳: 내 PR에 충돌, CI 실패, 변경 요청(최근 리뷰가 CHANGES_REQUESTED), 풀리지 않은 리뷰 스레드가 있다.
 *   남의 PR이면 같은 문제가 있어도 작성자가 고칠 차례라 기다리는 중이다.
 *   "나"는 토큰 주인이다. 토큰이 없으면 누구인지 몰라서 모든 PR을 내 PR로 본다(개인 저장소 기준).
 * - 기다리는 중: 문제는 없지만 CI가 도는 중이거나, 나 말고 다른 사람의 리뷰를 기다린다.
 * - 판단 못 함: 토큰이 있는데 토큰 주인·스레드를 읽지 못했거나(누구 차례인지, 스레드가 남았는지 모른다),
 *   리뷰·스레드·CI를 끝까지 읽지 못해 승인할 곳으로 둘 수 없다.
 * - 승인할 곳: 위에 하나도 걸리지 않는다(문제 없음, CI 통과 또는 CI 없음, 기다리는 다른 리뷰 없음).
 * 충돌 여부를 GitHub이 아직 계산하지 못했으면(mergeable=null) 막지 않고 까닭에 적는다.
 */
import type { GithubClient } from '../../adapters/github/client.ts';

/** 한 번에 보는 저장소 수 */
export const MAX_REPOS = 5;
/** 저장소마다 보는 열린 PR 수(최근에 바뀐 것부터) */
export const MAX_PRS = 10;
const MAX_TITLE = 80;
/** 리뷰·CI 결과를 이어 읽는 페이지 수(한 페이지 100개). 넘으면 끝까지 확인 못 함으로 둔다. */
export const MAX_PAGES = 3;
const PAGE = 100;

export type Repo = { owner: string; name: string };

/**
 * git 원격 주소에서 GitHub 저장소를 뽑는다. github.com이 아니면 null.
 * 받는 모양: https://github.com/o/r(.git), git@github.com:o/r.git, ssh://git@github.com(:22)/o/r.git
 */
export function parseRepo(url: string): Repo | null {
  const m =
    /^(?:https:\/\/(?:[^@/\s]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com(?::\d{1,5})?\/)([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})\/?$/i.exec(
      url.trim(),
    );
  if (!m) return null;
  const name = (m[2] as string).replace(/\.git$/i, '');
  if (!name || name === '.' || name === '..') return null;
  return { owner: m[1] as string, name };
}

export const repoKey = (r: Repo) => `${r.owner}/${r.name}`;

/** CI 상태. ok는 실패·도는 중이 없다(CI가 없어도 ok). unknown은 읽지 않았다(충돌·초안·호출 상한). */
export type CiState = 'ok' | 'failure' | 'pending' | 'unknown';

/**
 * 나누는 데 쓰는 PR 한 개. mergeable: false면 충돌, null이면 GitHub이 아직 계산 중. changesRequested·approvedBy: 최근 리뷰가
 * 그 상태인 사람. pendingReviewers: 리뷰를 요청받고 아직 하지 않은 사람·팀. unresolvedThreads: 토큰이 없으면 몰라서 null.
 */
export type PrSnapshot = {
  number: number;
  title: string;
  url: string;
  author: string;
  draft: boolean;
  mergeable: boolean | null;
  ci: CiState;
  failedChecks: string[];
  changesRequested: string[];
  approvedBy: string[];
  pendingReviewers: string[];
  unresolvedThreads: number | null;
  /** 끝까지 읽지 못한 것(예: '리뷰', '리뷰 스레드', 'CI'). 하나라도 있으면 승인할 곳으로 두지 않는다. */
  unchecked: string[];
};

export type Bucket = 'check' | 'approve' | 'wait' | 'unknown';
export type Classified = { pr: PrSnapshot; bucket: Bucket; reasons: string[] };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * PR 하나를 나눈다(기준은 파일 머리 주석). me는 토큰 주인 login(토큰이 없으면 null).
 * identityFailed: 토큰이 있는데 토큰 주인과 스레드를 읽지 못했다(누구 차례인지, 스레드가 남았는지 모른다).
 */
export function classify(pr: PrSnapshot, me: string | null, identityFailed = false): Classified {
  const out = (bucket: Bucket, reasons: string[]) => ({ pr, bucket, reasons });
  if (pr.draft) return out('wait', ['초안']);
  const mine = me === null || same(pr.author, me);
  const problems = [
    pr.mergeable === false && '충돌',
    pr.ci === 'failure' &&
      `CI 실패${pr.failedChecks.length ? `(${pr.failedChecks.slice(0, 3).join(', ')})` : ''}`,
    // 리뷰를 끝까지 읽지 못했으면 뒤에 같은 사람의 승인이 있을 수 있어 변경 요청을 문제로 보지 않는다(판단 못 함으로 간다).
    !pr.unchecked.includes('리뷰') &&
      pr.changesRequested.length > 0 &&
      `변경 요청(${pr.changesRequested.join(', ')})`,
    (pr.unresolvedThreads ?? 0) > 0 && `풀리지 않은 리뷰 스레드 ${pr.unresolvedThreads}개`,
  ].filter((p): p is string => !!p);
  if (problems.length) {
    // 끝까지 읽지 못한 것이 있으면 함께 알린다(그 안에 다른 문제가 더 있을 수 있다).
    if (pr.unchecked.length)
      problems.push(`끝까지 확인하지 못했어요(${[...new Set(pr.unchecked)].join(', ')})`);
    if (identityFailed)
      return out('unknown', [...problems, '토큰 주인을 확인하지 못해 누구 차례인지 몰라요']);
    return mine ? out('check', problems) : out('wait', [...problems, '작성자가 고칠 차례']);
  }
  const unread = [...(identityFailed ? ['리뷰 스레드'] : []), ...pr.unchecked];
  if (unread.length) return out('unknown', [`끝까지 확인하지 못했어요(${[...new Set(unread)].join(', ')})`]);
  const others = pr.pendingReviewers.filter((r) => me === null || !same(r, me));
  const waits = [
    pr.ci === 'pending' && 'CI 도는 중',
    pr.ci === 'unknown' && 'CI 상태 모름',
    others.length > 0 && `리뷰 기다림(${others.join(', ')})`,
  ].filter((p): p is string => !!p);
  if (waits.length) return out('wait', waits);
  return out('approve', [
    'CI 통과',
    pr.approvedBy.length ? `승인 ${pr.approvedBy.join(', ')}` : '리뷰 지적 없음',
    ...(pr.mergeable === null ? ['충돌 여부는 GitHub이 아직 계산 중'] : []),
  ]);
}

// --- GitHub에서 읽기(REST, 토큰이 있으면 스레드 수만 GraphQL)

type RestUser = { login?: string } | null;
type RestPr = {
  number: number;
  title?: string;
  html_url?: string;
  user?: RestUser;
  draft?: boolean;
  state?: string;
  head?: { sha?: string };
  mergeable?: boolean | null;
  mergeable_state?: string;
  requested_reviewers?: RestUser[];
  requested_teams?: { slug?: string }[];
};
type RestReview = { user?: RestUser; state?: string };
type CheckRuns = {
  total_count?: number;
  check_runs?: { name?: string; status?: string; conclusion?: string | null }[];
};
type Statuses = { total_count?: number; statuses?: { context?: string; state?: string }[] };

const FAILED = new Set(['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure', 'error']);

/**
 * 한 저장소를 읽은 결과. more는 열린 PR이 MAX_PRS개보다 많음, skipped는 상한·오류로 못 읽은 PR, me는 토큰 주인.
 * identityFailed: 토큰이 있는데 토큰 주인·스레드(GraphQL)를 읽지 못했다.
 */
export type RepoOverview = {
  repo: string;
  prs: PrSnapshot[];
  more: boolean;
  skipped: number[];
  error: string | null;
  me: string | null;
  identityFailed: boolean;
};

/** 최근 의견(승인·변경 요청)을 사람마다 하나씩. 작성자 자신의 리뷰와 그냥 댓글(COMMENTED)은 뺀다. */
function latestReviews(reviews: RestReview[], author: string): Map<string, string> {
  const by = new Map<string, string>();
  for (const r of reviews) {
    const who = r.user?.login;
    if (!who || same(who, author)) continue;
    if (r.state === 'APPROVED' || r.state === 'CHANGES_REQUESTED') by.set(who, r.state);
    else if (r.state === 'DISMISSED') by.delete(who);
  }
  return by;
}

/** check run과 예전 방식 commit status를 합쳐 CI 상태를 정한다. */
export function ciState(runs: CheckRuns, statuses: Statuses): { ci: CiState; failed: string[] } {
  const failed: string[] = [];
  let pending = false;
  for (const c of runs.check_runs ?? []) {
    if (c.status !== 'completed') pending = true;
    else if (c.conclusion && FAILED.has(c.conclusion)) failed.push(c.name ?? '?');
  }
  for (const s of statuses.statuses ?? []) {
    if (s.state === 'pending') pending = true;
    else if (s.state && FAILED.has(s.state)) failed.push(s.context ?? '?');
  }
  return { ci: failed.length ? 'failure' : pending ? 'pending' : 'ok', failed };
}

async function snapshot(gh: GithubClient, base: string, listed: RestPr): Promise<PrSnapshot> {
  const author = listed.user?.login ?? '?';
  const pr: PrSnapshot = {
    number: listed.number,
    title: oneLine(listed.title ?? '', MAX_TITLE),
    url: listed.html_url ?? '',
    author,
    draft: !!listed.draft,
    mergeable: null,
    ci: 'unknown',
    failedChecks: [],
    changesRequested: [],
    approvedBy: [],
    pendingReviewers: [
      ...(listed.requested_reviewers ?? []).map((u) => u?.login ?? '?'),
      ...(listed.requested_teams ?? []).map((t) => `팀 ${t.slug ?? '?'}`),
    ],
    unresolvedThreads: null,
    unchecked: [],
  };
  // 초안은 기다리는 중으로만 보여서 더 읽지 않는다(호출을 아낀다).
  if (pr.draft) return pr;
  // 목록에는 충돌 여부가 없어 PR을 하나씩 읽는다(PR 하나만 읽었으면 그 답을 쓴다).
  const detail = 'mergeable' in listed ? listed : await gh.get<RestPr>(`${base}/pulls/${pr.number}`);
  pr.mergeable = typeof detail.mergeable === 'boolean' ? detail.mergeable : null;
  // 리뷰는 오래된 것부터 온다. 다음 페이지가 있으면 MAX_PAGES까지 이어 읽어 사람마다 가장 최근 의견을 정한다.
  const all: RestReview[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const got = await gh.get<RestReview[]>(
      `${base}/pulls/${pr.number}/reviews?per_page=${PAGE}&page=${page}`,
    );
    all.push(...got);
    if (got.length < PAGE) break;
    if (page === MAX_PAGES) pr.unchecked.push('리뷰');
  }
  const reviews = latestReviews(all, author);
  for (const [who, state] of reviews) (state === 'APPROVED' ? pr.approvedBy : pr.changesRequested).push(who);
  // clean이면 GitHub이 충돌도 실패·도는 CI도 없다고 본 것이고, 충돌이면 이미 확인할 곳이라 CI를 읽지 않는다.
  if (detail.mergeable_state === 'clean') pr.ci = 'ok';
  else if (pr.mergeable !== false && detail.head?.sha) {
    const sha = encodeURIComponent(detail.head.sha);
    const runs = await pages<CheckRuns>(gh, `${base}/commits/${sha}/check-runs`, (r) => r.check_runs ?? []);
    const statuses = await pages<Statuses>(gh, `${base}/commits/${sha}/status`, (r) => r.statuses ?? []);
    if (runs.partial || statuses.partial) pr.unchecked.push('CI');
    const { ci, failed } = ciState(runs.all, statuses.all);
    pr.ci = ci;
    pr.failedChecks = failed;
  }
  return pr;
}

/**
 * total_count가 있는 목록(check run, commit status)을 MAX_PAGES까지 이어 읽어 합친다. partial: 그래도 다 못 읽었다.
 * total_count가 없으면 첫 페이지를 전부로 본다.
 */
async function pages<T extends { total_count?: number }>(
  gh: GithubClient,
  path: string,
  items: (r: T) => unknown[],
): Promise<{ all: T; partial: boolean }> {
  const first = await gh.get<T>(`${path}?per_page=${PAGE}&page=1`);
  const got = [...items(first)];
  const total = first.total_count ?? got.length;
  for (let page = 2; got.length < total && page <= MAX_PAGES; page++) {
    const more = items(await gh.get<T>(`${path}?per_page=${PAGE}&page=${page}`));
    if (!more.length) break;
    got.push(...more);
  }
  const key = 'check_runs' in first ? 'check_runs' : 'statuses';
  return { all: { ...first, [key]: got } as T, partial: got.length < total };
}

/** 풀리지 않은 리뷰 스레드 수와 토큰 주인. 토큰이 있을 때만 부른다(GraphQL은 인증이 필요하다). */
const THREAD_FIELDS = 'number reviewThreads(first: 100) { pageInfo { hasNextPage } nodes { isResolved } }';
/** 최근에 바뀐 열린 PR MAX_PRS개(REST 목록과 같은 순서) */
const THREADS = `query($o: String!, $n: String!) { viewer { login } repository(owner: $o, name: $n) {
  pullRequests(states: OPEN, first: ${MAX_PRS}, orderBy: {field: UPDATED_AT, direction: DESC}) {
    nodes { ${THREAD_FIELDS} } } } }`;
/** 번호로 정한 PR 하나(최근 MAX_PRS개 밖이어도 읽는다) */
const THREADS_ONE = `query($o: String!, $n: String!, $num: Int!) { viewer { login } repository(owner: $o, name: $n) {
  pullRequest(number: $num) { ${THREAD_FIELDS} } } }`;
type ThreadNode = {
  number: number;
  reviewThreads: { pageInfo?: { hasNextPage?: boolean }; nodes: { isResolved: boolean }[] };
};

/**
 * 저장소 하나의 열린 PR(number를 주면 그 PR 하나)을 읽는다. 던지지 않는다: 오류는 error에, 상한으로 못 읽은 PR은 skipped에.
 * me는 토큰이 있을 때 토큰 주인 login이다.
 */
export async function readRepo(gh: GithubClient, repo: Repo, number?: number): Promise<RepoOverview> {
  const base = `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;
  const view: RepoOverview = {
    repo: repoKey(repo),
    prs: [],
    more: false,
    skipped: [],
    error: null,
    me: null,
    identityFailed: false,
  };
  let listed: RestPr[];
  try {
    if (number) {
      const one = await gh.get<RestPr>(`${base}/pulls/${number}`);
      if (one.state !== 'open') return { ...view, error: `#${number}은(는) 열린 PR이 아니에요.` };
      listed = [one];
    } else {
      listed = await gh.get<RestPr[]>(
        `${base}/pulls?state=open&sort=updated&direction=desc&per_page=${MAX_PRS + 1}`,
      );
      view.more = listed.length > MAX_PRS;
      listed = listed.slice(0, MAX_PRS);
    }
  } catch (e) {
    return { ...view, error: (e as Error).message };
  }
  const counts = new Map<number, { open: number; more: boolean }>();
  if (gh.authenticated && listed.length) {
    try {
      type Repository = { pullRequests?: { nodes: ThreadNode[] }; pullRequest?: ThreadNode | null } | null;
      const d = await gh.graphql<{ viewer: { login: string }; repository: Repository }>(
        number ? THREADS_ONE : THREADS,
        number ? { o: repo.owner, n: repo.name, num: number } : { o: repo.owner, n: repo.name },
      );
      view.me = d.viewer.login;
      const nodes = number ? [d.repository?.pullRequest] : (d.repository?.pullRequests?.nodes ?? []);
      for (const n of nodes)
        if (n)
          counts.set(n.number, {
            open: n.reviewThreads.nodes.filter((t) => !t.isResolved).length,
            more: !!n.reviewThreads.pageInfo?.hasNextPage,
          });
    } catch {
      // 토큰 주인·스레드를 못 읽었다. 그에 따라 달라지는 PR은 판단 못 함으로 둔다(모든 PR을 내 PR로 보지 않는다).
      view.identityFailed = true;
    }
  }
  for (const p of listed) {
    try {
      const s = await snapshot(gh, base, p);
      const c = counts.get(s.number);
      s.unresolvedThreads = c?.open ?? null;
      // 토큰이 있는데 이 PR의 스레드가 답에 없거나 다음 페이지가 있으면 끝까지 확인하지 못한 것이다.
      if (gh.authenticated && !view.identityFailed && (!c || c.more)) s.unchecked.push('리뷰 스레드');
      view.prs.push(s);
    } catch (e) {
      view.skipped.push(p.number);
      view.error ??= (e as Error).message;
    }
  }
  return view;
}

// --- 모델·사용자가 읽을 글

const LABEL: Record<Bucket, string> = {
  check: '확인할 곳',
  approve: '승인할 곳',
  wait: '기다리는 중',
  unknown: '판단 못 함',
};

/** 한 저장소의 결과 글. PR 제목은 바깥 글이라 한 줄로 줄여 넣는다. */
export function formatRepo(v: RepoOverview): string {
  const head = `## ${v.repo}${v.more ? ` (열린 PR이 ${MAX_PRS}개보다 많아 최근 ${MAX_PRS}개만 봤어요)` : ''}`;
  const lines = [head];
  if (!v.prs.length && !v.skipped.length)
    lines.push(v.error ? `읽지 못했어요: ${v.error}` : '열린 PR이 없어요.');
  if (v.identityFailed)
    lines.push('토큰 주인과 리뷰 스레드를 읽지 못했어요. 그에 따라 달라지는 PR은 판단 못 함으로 두었어요.');
  const groups: Record<Bucket, Classified[]> = { check: [], approve: [], wait: [], unknown: [] };
  for (const pr of v.prs) {
    const c = classify(pr, v.me, v.identityFailed);
    groups[c.bucket].push(c);
  }
  for (const [bucket, list] of Object.entries(groups) as [Bucket, Classified[]][]) {
    if (!list.length) continue;
    lines.push(`${LABEL[bucket]} (${list.length})`);
    for (const c of list)
      lines.push(
        `- #${c.pr.number} ${c.pr.title} (작성 ${c.pr.author}) — ${c.reasons.join(', ')} · ${c.pr.url}`,
      );
  }
  if (v.skipped.length)
    lines.push(`확인 못 함 (${v.skipped.length}): ${v.skipped.map((n) => `#${n}`).join(', ')} — ${v.error}`);
  return lines.join('\n');
}

function oneLine(s: string, max: number): string {
  const chars = [...s.replace(/\s+/g, ' ').trim()];
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : chars.join('');
}
