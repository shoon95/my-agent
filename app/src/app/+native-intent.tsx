import { holdForSession } from '@/features/connections/oauth';

/**
 * 앱 링크로 열릴 때. 로그인 창이 열려 있는 동안 온 로그인 결과(myagent://oauth?…)는 그 창의 흐름이 받으므로
 * 화면을 열지 않는다. 그 밖에는 주소대로 연다(로그인 창 없이 온 결과는 oauth 화면이 마친다).
 */
export function redirectSystemPath({ path }: { path: string; initial: boolean }) {
  return holdForSession(path) ? null : path;
}
