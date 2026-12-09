import { formatWhen } from '../../shared/format.ts';
import type { Job, JobAttempt, Project, ProjectInput, Worker } from './api';

/** 글자 수 상한(서버 workers/service.ts·projects/store.ts와 같다) */
export const LIMITS = { name: 40, repo: 300, rules: 4000 } as const;
/** 서버가 받는 git 원격 주소 모양 */
const REPO = /^(https:\/\/|git@|ssh:\/\/)\S+$/;
const count = (s: string) => [...s].length;

export function checkName(v: string, what: '컴퓨터' | '프로젝트'): string | null {
  const s = v.trim();
  if (!s) return `${what} 이름을 적어 주세요.`;
  return count(s) > LIMITS.name ? `이름은 ${LIMITS.name}자까지예요.` : null;
}

export const REPO_HINT = 'https://github.com/나/저장소.git 또는 git@github.com:나/저장소.git 처럼 git 원격 주소를 넣어요.';

export function checkRepo(v: string): string | null {
  const s = v.trim();
  if (!s) return '저장소 주소를 넣어 주세요.';
  if (s.length > LIMITS.repo) return `주소는 ${LIMITS.repo}자까지예요.`;
  if (/^http:\/\//i.test(s)) return 'http 주소는 쓸 수 없어요. https://로 시작하는 주소를 넣어 주세요.';
  if (!REPO.test(s)) return `저장소 주소 형식이 아니에요. ${REPO_HINT}`;
  return null;
}

export type ProjectField = 'name' | 'repo' | 'rules' | 'workers';
export type ProjectErrors = Partial<Record<ProjectField, string>>;
export type ProjectDraft = ProjectInput;

export const projectDraft = (p?: Project): ProjectDraft => ({ name: p?.name ?? '', repo: p?.repo ?? '', rules: p?.rules ?? '', workerIds: p?.workerIds ?? [] });

/** 보내기 전 검사. 맞으면 다듬은 값 */
export function validateProject(d: ProjectDraft): { ok: true; input: ProjectInput } | { ok: false; errors: ProjectErrors } {
  const errors: ProjectErrors = {};
  const name = checkName(d.name, '프로젝트');
  const repo = checkRepo(d.repo);
  if (name) errors.name = name;
  if (repo) errors.repo = repo;
  if (count(d.rules.trim()) > LIMITS.rules) errors.rules = `저장소 규칙은 ${LIMITS.rules}자까지예요.`;
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, input: { name: d.name.trim(), repo: d.repo.trim(), rules: d.rules.trim(), workerIds: [...new Set(d.workerIds)].sort((a, b) => a - b) } };
}

/** 프로젝트·컴퓨터 저장 실패(400·409)를 칸과 화면 문구로 */
export function saveError(code: string, message: string): { field: ProjectField | null; text: string } {
  if (code === 'bad_name' || code === 'name_taken') return { field: 'name', text: message };
  if (code === 'bad_repo') return { field: 'repo', text: `서버가 받지 않는 주소예요. ${REPO_HINT}` };
  if (code === 'bad_rules') return { field: 'rules', text: message };
  if (code === 'unknown_worker') return { field: 'workers', text: '고른 컴퓨터 중에 지워진 것이 있어요. 다시 골라 주세요.' };
  return { field: null, text: message };
}

/** 고른 컴퓨터 가운데 지금 목록에 있는 것만(다른 기기에서 지운 컴퓨터는 빼서 보내고 세지 않는다) */
export const knownWorkers = (ids: number[], workers: { id: number }[]) => ids.filter((id) => workers.some((w) => w.id === id));

/** 컴퓨터 하나를 고르거나 뺀 id 목록(id 순, 중복 없음) */
export const toggleWorker = (ids: number[], id: number, on: boolean) => [...new Set(on ? [...ids, id] : ids.filter((x) => x !== id))].sort((a, b) => a - b);

/** "마지막 신호 오후 3:05" 또는 "아직 연결한 적 없어요" */
export const lastSignal = (w: Worker, now: number) => (w.lastSeenAt === null ? '아직 연결한 적 없어요' : `마지막 신호 ${formatWhen(w.lastSeenAt, now)}`);

/** 작업자가 보낸 정보 중 보일 것: "darwin-25.6.0 · arm64 · 작업자 0.1.0" */
export function workerInfoText(info: Worker['info']): string | null {
  if (!info) return null;
  const s = (k: string) => (typeof info[k] === 'string' ? (info[k] as string) : null);
  const version = s('version');
  return [s('os'), s('arch'), version && `작업자 ${version}`].filter(Boolean).join(' · ') || null;
}

/** 프로젝트 목록의 컴퓨터 요약 */
export function projectWorkersText(p: Project, workers: Worker[]): string {
  const mine = workers.filter((w) => p.workerIds.includes(w.id));
  if (!mine.length) return '맡을 컴퓨터 없음';
  return `컴퓨터 ${mine.length}대 · 켜짐 ${mine.filter((w) => w.online).length}대`;
}

export type Tone = 'muted' | 'accent' | 'danger';
export type JobView = { label: string; tone: Tone; detail: string };

/**
 * 작업 상태를 화면 표시로. 서버 상태는 다섯 가지지만 이어받는 중은 따로 보인다.
 * - queued: 받은 적이 없으면 대기, 받은 적이 있으면(맡던 컴퓨터가 꺼짐) 이어받음
 * - running: 이어받은 적이 있으면 이어받음, 아니면 진행 중
 */
export function jobView(j: Job, workerName: (id: number) => string): JobView {
  const who = j.workerId === null ? null : workerName(j.workerId);
  if (j.status === 'queued') {
    if (j.acceptedAt !== null) return { label: '이어받음', tone: 'accent', detail: '맡던 컴퓨터가 꺼져 이어받을 컴퓨터를 기다려요.' };
    return { label: '대기', tone: 'muted', detail: who ? `${who}에 보냈어요. 받기를 기다려요.` : '맡을 컴퓨터가 켜지면 시작해요.' };
  }
  if (j.status === 'running') {
    if (j.takeovers > 0) return { label: '이어받음', tone: 'accent', detail: `${who ?? '다른 컴퓨터'}에서 이어서 하고 있어요(이어받기 ${j.takeovers}번).` };
    return { label: '진행 중', tone: 'accent', detail: `${who ?? '컴퓨터'}에서 하고 있어요.` };
  }
  if (j.status === 'done') return { label: '끝남', tone: 'muted', detail: j.prUrl ? 'PR을 만들었어요.' : '끝냈어요.' };
  if (j.status === 'failed') return { label: '실패', tone: 'danger', detail: j.error ?? '실패했어요.' };
  return { label: '취소', tone: 'muted', detail: '내가 멈췄어요.' };
}

export const isActive = (j: Pick<Job, 'status'>) => j.status === 'queued' || j.status === 'running';

/** 작업자에게 보낸 한 번이 끝난 까닭 */
const END_TEXT: Record<string, string> = {
  done: '끝냄',
  failed: '실패',
  cancelled: '취소',
  no_accept: '받지 않음(시간 초과)',
  offline: '컴퓨터 꺼짐',
  lost: '다시 배정',
};

/** "맥북 · 오후 3:05 보냄 · 받음 · 컴퓨터 꺼짐" */
export function attemptText(a: JobAttempt, workerName: (id: number) => string, now: number): string {
  const end = a.endedAt === null ? (a.acceptedAt === null ? '받기를 기다림' : '하는 중') : (END_TEXT[a.endReason ?? ''] ?? a.endReason ?? '끝남');
  return [a.workerId === null ? '지운 컴퓨터' : workerName(a.workerId), `${formatWhen(a.offeredAt, now)} 보냄`, a.acceptedAt !== null ? '받음' : null, end]
    .filter(Boolean)
    .join(' · ');
}

/** 커밋 id 앞 7자 */
export const shortSha = (sha: string) => sha.slice(0, 7);

/** 열어도 되는 PR 주소(https만). 다른 scheme(javascript:, intent:, tel:, 앱 딥링크 등)이나 잘못된 주소면 null. */
export function safeLink(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname ? u.href : null;
  } catch {
    return null;
  }
}

/** 이벤트로 온 작업을 목록에 넣는다(같은 id면 바꾸고, 없으면 넣는다). 최근 것부터. */
export function upsertJob(jobs: Job[], job: Job): Job[] {
  const { message: _, ...clean } = job as Job & { message?: unknown };
  return [clean as Job, ...jobs.filter((j) => j.id !== job.id)].sort((a, b) => b.id - a.id);
}

/** 이벤트로 온 켜짐·꺼짐을 목록에 넣는다. 켜짐이 되면 마지막 신호를 지금으로 둔다. */
export function setWorkerOnline(workers: Worker[], e: { id: number; online: boolean }, now: number): Worker[] {
  return workers.map((w) => (w.id === e.id ? { ...w, online: e.online, lastSeenAt: e.online ? now : w.lastSeenAt } : w));
}

/** 작업자 설정 파일에 넣을 내용. 토큰 자리는 비워 두고 화면에서 복사한 토큰을 넣게 한다. */
export const workerConfig = (url: string) => `{ "url": "${url}", "token": "복사한 토큰" }`;
