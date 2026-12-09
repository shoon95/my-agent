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
 * Google 연결로 봇이 하는 일과 그 일에 필요한 범위. any 중 하나라도 허락받았으면 그 일을 한다.
 * any의 첫 값이 서버가 로그인 때 요청하는 범위다(서버의 Google 로그인 scope와 같게 둔다).
 * 사용자는 Google 동의 화면에서 일부를 빼고 허락할 수 있다.
 */
export const GOOGLE_SERVICES = [
  { label: '캘린더', scopes: [{ any: ['calendar.events'], can: '일정 보기·만들기·바꾸기' }] },
  {
    label: '메일',
    scopes: [
      { any: ['gmail.readonly'], can: '메일 찾기·읽기' },
      { any: ['gmail.compose'], can: '초안 쓰기·보내기' },
    ],
  },
  // 드라이브는 지금 전체 범위(drive) 하나를 요청한다. 예전 연결은 drive.readonly·drive.file만 있어
  // 찾기·읽기·올리기는 하고 고치기·휴지통만 못 한다(서버 drive.ts와 같은 규칙).
  {
    label: '드라이브',
    scopes: [
      { any: ['drive', 'drive.readonly'], can: '파일 찾기·읽기' },
      { any: ['drive', 'drive.file'], can: '파일 올리기' },
      { any: ['drive'], can: '파일 고치기·휴지통으로 옮기기' },
    ],
  },
] as const;

/** 허락받지 못한 권한이 있는 서비스. all이면 그 서비스를 아예 못 쓰고, 아니면 cannot에 적은 일만 못 한다. */
export type MissingAccess = { label: string; all: boolean; cannot: string[] };
/** 서비스별로 빠진 권한. 서버가 범위를 모르면(예전 서버·아직 갱신 전인 예전 연결) 빈 목록 */
export function missingAccess(c: Pick<Connection, 'kind' | 'oauth'>): MissingAccess[] {
  const granted = c.oauth?.scopes;
  if (!isGoogle(c) || !granted) return [];
  const has = new Set(granted);
  return GOOGLE_SERVICES.flatMap((s) => {
    const lost = s.scopes.filter((x) => !x.any.some((a) => has.has(SCOPE + a)));
    return lost.length ? [{ label: s.label, all: lost.length === s.scopes.length, cannot: lost.map((x) => x.can) }] : [];
  });
}
/** 빠진 권한이 하나라도 있는 서비스 이름 */
export const missingServices = (c: Pick<Connection, 'kind' | 'oauth'>) => missingAccess(c).map((m) => m.label);
/** 연결은 됐지만 허락받지 못한 권한이 있을 때의 상태 표시 */
export const PARTIAL_TEXT = '권한 일부';
/** 받침이 있으면 '은', 없으면 '는' */
const topic = (w: string) => {
  const code = w.charCodeAt(w.length - 1) - 0xac00;
  return code >= 0 && code <= 11171 && code % 28 !== 0 ? '은' : '는';
};
/**
 * 빠진 권한 안내. 아예 못 쓰는 서비스와 일부만 못 하는 일을 나눠 알린다.
 * 그 일까지 쓰려면 다시 로그인해 허락해야 한다(동의 화면에서 뺐거나, 서비스가 늘기 전에 연결했을 때).
 */
export function missingText(list: MissingAccess[]): string | null {
  if (!list.length) return null;
  const none = list.filter((m) => m.all).map((m) => m.label);
  const parts = [
    ...(none.length ? [`${none.join('·')} 권한이 없어서 봇이 쓰지 못해요.`] : []),
    ...list.filter((m) => !m.all).map((m) => `${m.label}${topic(m.label)} 쓸 수 있지만 ${m.cannot.join('·')}는 못 해요.`),
  ];
  return `${parts.join(' ')} 이것까지 쓰려면 다시 로그인해 권한을 허락해 주세요.`;
}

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
 * 빠진 권한이 일부 기능뿐이면 다시 로그인 버튼은 두되 앞에 두지 않는다(아예 못 쓰는 서비스가 있을 때만 앞에).
 */
export type ConnectionView = OAuthView & { google: boolean; refresh: boolean; authText: string | null; loginHint: string; missing: string | null };
export function connectionView(c: Pick<Connection, 'kind' | 'oauth'>, problem: FetchProblem | null): ConnectionView {
  if (!isGoogle(c))
    return { ...oauthView(c, problem), google: false, refresh: true, authText: null, loginHint: '열린 창에서 서비스에 로그인해 주세요. 끝나면 이 화면으로 돌아와요.', missing: null };
  const s = googleStatus(c, problem);
  const lost = s === 'connected' ? missingAccess(c) : [];
  const missing = missingText(lost);
  const authText = {
    none: '아직 Google 계정에 로그인하지 않았어요. 로그인하기 전에는 봇이 Google 캘린더·메일·드라이브를 쓰지 못해요.',
    reauth: 'Google이 로그인을 더 이어 주지 않아요. 다시 로그인하기 전까지 봇이 Google 캘린더·메일·드라이브를 쓰지 못해요.',
    connected: 'Google 계정에 로그인해 연결했어요. 로그인이 끝나지 않게 서버가 알아서 이어 가요.',
  }[s];
  return {
    status: missing ? PARTIAL_TEXT : GOOGLE_STATUS_TEXT[s],
    login: s === 'none' ? 'Google 계정으로 로그인' : '다시 로그인',
    loginPrimary: s !== 'connected' || lost.some((m) => m.all),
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
