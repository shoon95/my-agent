import { formatWhen } from '../../shared/format.ts';
import type { Project, ProjectInput, Worker } from './api';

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

/** 이벤트로 온 켜짐·꺼짐을 목록에 넣는다. 켜짐이 되면 마지막 신호를 지금으로 둔다. */
export function setWorkerOnline(workers: Worker[], e: { id: number; online: boolean }, now: number): Worker[] {
  return workers.map((w) => (w.id === e.id ? { ...w, online: e.online, lastSeenAt: e.online ? now : w.lastSeenAt } : w));
}

/** 작업자 설정 파일에 넣을 내용. 토큰 자리는 비워 두고 화면에서 복사한 토큰을 넣게 한다. */
export const workerConfig = (url: string) => `{ "url": "${url}", "token": "복사한 토큰" }`;
