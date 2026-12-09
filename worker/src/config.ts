import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

/** 작업자 설정. token은 어디에도 출력하지 않는다. */
export type Config = { url: string; token: string };

export class ConfigError extends Error {}

export const defaultConfigPath = () => join(homedir(), '.config', 'my-agent-worker', 'config.json');

/**
 * 설정을 읽는다. 환경 변수(MY_AGENT_URL, MY_AGENT_WORKER_TOKEN)가 먼저이고, 빠진 값만 설정 파일에서 찾는다.
 * 설정 파일을 다른 사용자도 읽을 수 있으면 warnings에 경고를 담는다(막지는 않는다).
 */
export function loadConfig(opts: {
  env: Record<string, string | undefined>;
  path?: string;
  platform?: string;
}): { config: Config; warnings: string[] } {
  const path = opts.path ?? defaultConfigPath();
  const warnings: string[] = [];
  let url = opts.env.MY_AGENT_URL?.trim() || '';
  let token = opts.env.MY_AGENT_WORKER_TOKEN?.trim() || '';
  if (!url || !token) {
    const file = readFile(path);
    if (file) {
      url ||= typeof file.url === 'string' ? file.url.trim() : '';
      token ||= typeof file.token === 'string' ? file.token.trim() : '';
      if ((opts.platform ?? process.platform) !== 'win32' && (statSync(path).mode & 0o077) !== 0)
        warnings.push(`설정 파일을 다른 사용자도 읽을 수 있어요. chmod 600 ${path} 로 막아 주세요.`);
    }
  }
  if (!url || !token)
    throw new ConfigError(
      `서버 주소와 작업자 토큰이 필요해요. 환경 변수 MY_AGENT_URL·MY_AGENT_WORKER_TOKEN을 쓰거나 ${path} 에 {"url": "...", "token": "..."}을 넣어 주세요.`,
    );
  if (!isHttpUrl(url))
    throw new ConfigError('서버 주소는 http:// 또는 https://로 시작하는 올바른 주소여야 해요.');
  if (!/^wk_[A-Za-z0-9_-]+$/.test(token))
    throw new ConfigError(
      '작업자 토큰 모양이 맞지 않아요(wk_로 시작). 앱에서 받은 토큰을 그대로 넣어 주세요.',
    );
  return { config: { url: url.replace(/\/+$/, ''), token }, warnings };
}

/** 설정 파일이 없으면 undefined. 내용은 오류 문구에 넣지 않는다(토큰이 들어 있다). */
function readFile(path: string): { url?: unknown; token?: unknown } | undefined {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new ConfigError(`설정 파일을 읽지 못했어요: ${path} (${(e as NodeJS.ErrnoException).code})`);
  }
  try {
    const v: unknown = JSON.parse(text);
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as { url?: unknown; token?: unknown };
  } catch {}
  throw new ConfigError(`설정 파일이 JSON 객체가 아니에요: ${path}`);
}

/** http·https이고 URL로 읽히는 주소인지(공백·잘못된 포트 등은 시작할 때 설정 오류로 멈춘다) */
const isHttpUrl = (url: string) =>
  !/\s/.test(url) && URL.canParse(url) && /^https?:$/.test(new URL(url).protocol);

/** 개발 작업 설정. 작업 폴더, 모델, 임시 커밋 push 간격. */
export type JobSettings = { workDir: string; model: string; pushSec: number };

/**
 * 개발 작업 설정을 환경 변수에서 읽는다.
 * MY_AGENT_WORK_DIR(기본 ~/.local/share/my-agent-worker), MY_AGENT_MODEL(기본 opus: 무거운 코딩),
 * MY_AGENT_PUSH_SEC(기본 300초, 10~3600).
 */
export function loadJobSettings(env: Record<string, string | undefined>, home = homedir()): JobSettings {
  const workDir = env.MY_AGENT_WORK_DIR?.trim() || join(home, '.local', 'share', 'my-agent-worker');
  if (!isAbsolute(workDir)) throw new ConfigError('MY_AGENT_WORK_DIR는 절대 경로여야 해요.');
  const model = env.MY_AGENT_MODEL?.trim() || 'opus';
  if (!/^[A-Za-z0-9._[\]-]{1,100}$/.test(model)) throw new ConfigError('MY_AGENT_MODEL 모양이 맞지 않아요.');
  const raw = env.MY_AGENT_PUSH_SEC?.trim();
  const pushSec = raw ? Number(raw) : 300;
  if (!Number.isInteger(pushSec) || pushSec < 10 || pushSec > 3600)
    throw new ConfigError('MY_AGENT_PUSH_SEC는 10~3600 사이의 정수(초)여야 해요.');
  return { workDir, model, pushSec };
}
