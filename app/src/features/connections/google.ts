import type { Connection, McpTool } from './api';
import { type FetchProblem, hostOf, toolTag } from './form.ts';
import { oauthErrorText, type OAuthView, oauthView } from './oauth.ts';

/**
 * 연결 종류(MCP 서버·Google 계정)에 따라 목록·연결 화면에 무엇을 보일지 정하는 순수 규칙.
 * MCP 서버는 예전 규칙을 그대로 쓰고, Google 계정만 따로 정한다.
 */

export const isGoogle = (c: Pick<Connection, 'kind'>) => c.kind === 'google';

/** Google 연결 만들기·로그인 실패 문구. 서버 운영자가 Google 로그인을 설정하지 않았으면 google_unavailable */
export const GOOGLE_UNAVAILABLE_TEXT = '서버에 Google 로그인이 아직 설정되지 않았어요. 서버 운영자가 먼저 Google 로그인을 설정해야 해요.';
export const googleErrorText = (code: string, fallback: string) => (code === 'google_unavailable' ? GOOGLE_UNAVAILABLE_TEXT : oauthErrorText(code, fallback));

export type GoogleStatus = 'connected' | 'reauth' | 'none';
export const GOOGLE_STATUS_TEXT: Record<GoogleStatus, string> = { connected: '연결됨', reauth: '다시 로그인 필요', none: '로그인 전' };
/** 로그인 상태: 아직 로그인 전, 연결됨, 다시 로그인 필요(서버가 갱신을 거절했거나 도구 호출에서 알게 됨) */
export function googleStatus(c: Pick<Connection, 'oauth'>, problem: FetchProblem | null = null): GoogleStatus {
  if (!c.oauth) return 'none';
  return c.oauth.status === 'reauth_required' || problem === 'reauth' ? 'reauth' : 'connected';
}

const SCOPE = 'https://www.googleapis.com/auth/';
/**
 * Google 연결로 봇이 쓰는 서비스와 서버가 로그인 때 요청하는 범위(서버의 Google 로그인 scope와 같게 둔다).
 * 사용자는 Google 동의 화면에서 일부를 빼고 허락할 수 있다.
 */
export const GOOGLE_SERVICES = [
  { label: '캘린더', scopes: ['calendar.events'] },
  { label: '메일', scopes: ['gmail.readonly', 'gmail.compose'] },
  // 드라이브는 읽기·고치기·휴지통까지 쓰는 전체 범위 하나다. 예전 범위(drive.readonly·drive.file)만 허락한 연결은
  // 고치기·지우기를 못 해서 빠진 것으로 보고 다시 로그인을 안내한다.
  { label: '드라이브', scopes: ['drive'] },
] as const;

/** 허락받지 못한 서비스 이름. 서버가 범위를 모르면(예전 서버·아직 갱신 전인 예전 연결) 빈 목록 */
export function missingServices(c: Pick<Connection, 'kind' | 'oauth'>): string[] {
  const granted = c.oauth?.scopes;
  if (!isGoogle(c) || !granted) return [];
  const has = new Set(granted);
  return GOOGLE_SERVICES.filter((s) => s.scopes.some((x) => !has.has(SCOPE + x))).map((s) => s.label);
}
/** 연결은 됐지만 허락받지 못한 서비스가 있을 때의 상태 표시 */
export const PARTIAL_TEXT = '권한 일부';
/** 빠진 권한 안내. 동의 화면에서 뺐거나, 서비스가 늘기 전에 연결했으면 다시 로그인해야 한다 */
export const missingText = (labels: string[]) =>
  labels.length ? `${labels.join('·')} 권한이 없어서 봇이 쓰지 못해요. 쓰려면 다시 로그인해 권한을 모두 허락해 주세요.` : null;

/** 목록 한 줄의 둘째 줄과 표시. MCP는 호스트와 "다시 로그인 필요", Google은 계정 이메일과 로그인 상태 */
export type RowView = { subtitle: string; tag: { label: string; strong: boolean } | null };
export function rowView(c: Pick<Connection, 'kind' | 'url' | 'oauth'>): RowView {
  if (!isGoogle(c)) return { subtitle: hostOf(c.url), tag: c.oauth?.status === 'reauth_required' ? { label: '다시 로그인 필요', strong: true } : null };
  const s = googleStatus(c);
  const subtitle = c.oauth?.account ?? 'Google 계정';
  if (s !== 'connected') return { subtitle, tag: { label: s === 'none' ? '로그인 필요' : GOOGLE_STATUS_TEXT.reauth, strong: true } };
  return { subtitle, tag: missingServices(c).length ? { label: PARTIAL_TEXT, strong: false } : null };
}

/**
 * 연결 화면에 보일 부분. 로그인 부분(OAuthView)에 더해:
 * refresh(도구 목록 다시 받기), authText(Google 계정 설명, MCP는 null), loginHint(로그인 창이 열려 있을 때 안내),
 * missing(연결됐지만 허락받지 못한 서비스 안내, 없으면 null. 이때는 다시 로그인 버튼을 앞에 둔다).
 * 주소 줄은 rowView의 subtitle을 쓴다(Google은 계정 이메일). Google은 토큰·다시 받기가 없고(서버가 정한 도구라 받을 것이 없다), 로그인 전에도 로그인 버튼을 앞에 둔다.
 */
export type ConnectionView = OAuthView & { google: boolean; refresh: boolean; authText: string | null; loginHint: string; missing: string | null };
export function connectionView(c: Pick<Connection, 'kind' | 'oauth'>, problem: FetchProblem | null): ConnectionView {
  if (!isGoogle(c))
    return { ...oauthView(c, problem), google: false, refresh: true, authText: null, loginHint: '열린 창에서 서비스에 로그인해 주세요. 끝나면 이 화면으로 돌아와요.', missing: null };
  const s = googleStatus(c, problem);
  const missing = s === 'connected' ? missingText(missingServices(c)) : null;
  const authText = {
    none: '아직 Google 계정에 로그인하지 않았어요. 로그인하기 전에는 봇이 Google 캘린더·메일·드라이브를 쓰지 못해요.',
    reauth: 'Google이 로그인을 더 이어 주지 않아요. 다시 로그인하기 전까지 봇이 Google 캘린더·메일·드라이브를 쓰지 못해요.',
    connected: 'Google 계정에 로그인해 연결했어요. 로그인이 끝나지 않게 서버가 알아서 이어 가요.',
  }[s];
  return {
    status: missing ? PARTIAL_TEXT : GOOGLE_STATUS_TEXT[s],
    login: s === 'none' ? 'Google 계정으로 로그인' : '다시 로그인',
    loginPrimary: s !== 'connected' || missing !== null,
    disconnect: s !== 'none',
    token: false,
    google: true,
    refresh: false,
    authText,
    loginHint: '열린 창에서 Google 계정에 로그인해 주세요. 끝나면 이 화면으로 돌아와요.',
    missing,
  };
}

/** Google 도구 설명 아래에 두는 승인 안내 */
export const GOOGLE_APPROVAL_TEXT =
  '일정 만들기·바꾸기·지우기, 메일 보내기, 드라이브 파일 고치기·지우기는 언제나 앱에서 내 승인을 받은 뒤에 해요. 메일 초안과 드라이브에 파일 올리기도 처음에는 승인을 받아요.';

/** 도구에 붙이는 표시. MCP는 예전 그대로, Google은 읽기 전용 아니면 모두 승인 필요(서버가 하한을 승인으로 둔다) */
export function toolTagFor(kind: Connection['kind'], t: McpTool): { label: string; strong: boolean } | null {
  if (kind === 'google') return t.readOnlyHint === true ? { label: '읽기 전용', strong: false } : { label: '승인 필요', strong: false };
  const label = toolTag(t);
  return label ? { label, strong: t.destructiveHint === true } : null;
}
