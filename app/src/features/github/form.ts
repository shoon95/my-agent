import type { GithubInfo } from './api';

/** 토큰 글자 수 상한(server/src/modules/github/routes.ts의 MAX_TOKEN과 같다) */
export const TOKEN_MAX = 255;
/** PR 정리 봇의 id(server/src/modules/github/template.ts의 PR_BOT_ID와 같다) */
export const PR_BOT_ID = 'pr-digest';

/** 보낼 토큰. 복사할 때 따라온 앞뒤 공백·줄바꿈만 뗀다. */
export const cleanToken = (v: string) => v.trim();

/** 토큰 칸 검사(서버 규칙: 비지 않고, 공백 없고, 255자 이하) */
export function checkToken(v: string): string | null {
  const s = cleanToken(v);
  if (!s) return '토큰을 넣어 주세요.';
  if (/\s/.test(s)) return '토큰에 공백이나 줄바꿈이 들어 있어요. GitHub에서 복사한 값을 그대로 붙여 넣어 주세요.';
  if (s.length > TOKEN_MAX) return `GitHub 토큰은 ${TOKEN_MAX}자까지예요.`;
  return null;
}

/** 토큰 상태 한 줄. 값은 서버가 주지 않으니 넣어 뒀는지와 끝 4자만 보인다. */
export function tokenStatus(info: GithubInfo): string {
  if (!info.token.set) return '넣은 토큰이 없어요. 공개 저장소만 읽어요.';
  return info.token.hint ? `토큰을 넣어 뒀어요 (끝 ${info.token.hint}).` : '토큰을 넣어 뒀어요.';
}

/** 연결 목록의 GitHub 줄 오른쪽 글. 읽는 중이면 빈칸, 읽기에 실패했고 전 값도 없으면 그렇다고 보인다. */
export function githubValue(info: GithubInfo | null | undefined, failed: boolean): string {
  if (info) return info.token.set ? '읽기 토큰 넣음' : '토큰 없음';
  return failed ? '불러오지 못했어요' : '';
}

/** 저장 실패(400·503)를 칸 오류로. 칸이 아닌 오류(연결 끊김 등)는 field가 null이다. */
export function tokenError(code: string, message: string): { field: 'token' | null; text: string } {
  if (code === 'bad_token') return { field: 'token', text: message };
  if (code === 'secrets_unavailable')
    return { field: 'token', text: '서버에 토큰을 암호화해 둘 키(SECRETS_KEY)가 없어 저장할 수 없어요. 서버 설정을 먼저 해 주세요.' };
  return { field: null, text: message };
}

/**
 * 토큰 만드는 법. 필요한 권한은 server/src/adapters/github/client.ts·overview.ts가 읽는 것만이다:
 * PR·리뷰·리뷰 스레드(Pull requests), check run(Checks), commit status(Commit statuses). Metadata는 GitHub이 자동으로 붙인다.
 */
export const TOKEN_STEPS = [
  'GitHub 설정 → Developer settings → Fine-grained tokens에서 새 토큰을 만들어요.',
  'Repository access에서 프로젝트에 등록한 저장소만 골라요.',
  'Repository permissions에서 Pull requests, Checks, Commit statuses를 Read-only로 둬요. 쓰기 권한은 주지 않아요.',
] as const;

/** 저장소를 지정하지 않은 PR 모아 보기가 한 번에 읽는 저장소 수(server/src/modules/github/overview.ts의 MAX_REPOS와 같다) */
export const MAX_REPOS = 5;

/**
 * git 원격 주소의 GitHub 저장소 'owner/name'(소문자). GitHub이 아니면 null.
 * server/src/modules/github/overview.ts의 parseRepo와 같은 규칙이다. PR 정리 봇은 이런 주소의 프로젝트만 읽는다.
 */
export function githubRepoKey(url: string): string | null {
  const m =
    /^(?:https:\/\/(?:[^@/\s]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com(?::\d{1,5})?\/)([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})\/?$/i.exec(
      url.trim(),
    );
  const name = m?.[2]?.replace(/\.git$/i, '');
  return name && name !== '.' && name !== '..' ? `${m?.[1]}/${name}`.toLowerCase() : null;
}

export const isGithubRepo = (url: string) => githubRepoKey(url) !== null;

/** 만들기 전 할 일 하나. required면 끝내야 만들 수 있다. */
export type SetupStep = { key: 'project' | 'token'; title: string; done: boolean; required: boolean; text: string };
export type PrDigestSetup = { exists: boolean; ready: boolean; steps: SetupStep[] };

/**
 * PR 정리 봇을 만들 수 있는지. 서버는 미리 막지 않지만, GitHub 저장소 프로젝트가 없으면 봇이 읽을 것이 없어 먼저 추가하게 한다.
 * 토큰은 공개 저장소만 읽을 때는 없어도 되니 막지 않고 알려만 준다.
 */
export function prDigestSetup(d: { info: GithubInfo; projects: { repo: string }[]; bots: { id: string }[] }): PrDigestSetup {
  const projects = d.projects.filter((p) => isGithubRepo(p.repo)).length;
  // 같은 저장소를 쓰는 프로젝트는 한 번만 읽는다(서버와 같다).
  const repos = new Set(d.projects.map((p) => githubRepoKey(p.repo)).filter(Boolean)).size;
  const limit = repos > MAX_REPOS ? ` 저장소를 정하지 않고 물으면 한 번에 ${MAX_REPOS}개까지 봐요. 나머지는 저장소를 정해 물어봐 주세요.` : '';
  const project: SetupStep = {
    key: 'project',
    title: 'GitHub 저장소 프로젝트',
    done: repos > 0,
    required: true,
    text: repos
      ? `GitHub 저장소를 쓰는 프로젝트를 ${projects}개 등록했어요(저장소 ${repos}개).${limit}`
      : '읽을 GitHub 저장소가 없어요. 개발 화면에서 GitHub 주소로 프로젝트를 먼저 추가해 주세요.',
  };
  const token: SetupStep = {
    key: 'token',
    title: 'GitHub 읽기 토큰',
    done: d.info.token.set,
    required: false,
    text: d.info.token.set ? 'GitHub 읽기 토큰을 넣어 뒀어요.' : '토큰이 없으면 공개 저장소만 읽어요. 비공개 저장소는 읽기 토큰을 넣어 주세요.',
  };
  const exists = d.bots.some((b) => b.id === PR_BOT_ID);
  return { exists, ready: !exists && project.done, steps: [project, token] };
}

/** 할 일 옆 표시: 끝냄, 꼭 필요, 골라서 */
export function stepTag(s: SetupStep): { label: string; tone: 'muted' | 'accent' | 'danger' } {
  if (s.done) return { label: '됨', tone: 'accent' };
  return s.required ? { label: '필요', tone: 'danger' } : { label: '선택', tone: 'muted' };
}

/** 만들기 실패. exists면 이미 있는 봇으로 가는 길을 보인다. */
export function prDigestError(code: string, message: string): { exists: boolean; text: string } {
  if (code === 'exists') return { exists: true, text: 'PR 정리 봇이 이미 있어요.' };
  if (code === 'too_many_routines') return { exists: false, text: `${message} 쓰지 않는 예약을 지운 뒤 다시 만들어 주세요.` };
  return { exists: false, text: message };
}

/** 만든 뒤 봇 허브 위에 보일 안내 */
export const prDigestNotice = (webhookSkipped: boolean) =>
  webhookSkipped
    ? 'PR 정리 봇을 만들었어요. 아침 예약은 꺼 둔 채로 두었고, 서버 보관함이 없어 PR 웹훅 예약은 만들지 않았어요.'
    : 'PR 정리 봇을 만들었어요. 아침 예약은 꺼 둔 채로 두었으니 예약에서 켜 주세요. PR 웹훅 예약은 GitHub 저장소에 웹훅 주소와 서명 비밀을 등록해야 동작해요. 등록하기 전에는 켜지 마세요.';
