import { readFileSync } from 'node:fs';
import { arch, hostname, platform, release } from 'node:os';

/** 패키지 버전. 하트비트 info에 실어 보낸다. */
export const VERSION = (
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
).version;

/** 하트비트에 실을 이 컴퓨터 정보. 서버 상한(2KB)보다 훨씬 작게 둔다. */
export function machineInfo(): Record<string, string> {
  return {
    os: `${platform()}-${release()}`.slice(0, 100),
    arch: arch(),
    hostname: hostname().slice(0, 255),
    version: VERSION,
    node: process.version,
  };
}
