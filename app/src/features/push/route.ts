/**
 * 알림을 눌렀을 때 열 화면을 정한다. 알림 data 모양은 server/src/modules/push/service.ts의 pushFor가 원본이다.
 * - 승인 요청 {type:'approval', approvalId, botId} → 승인 화면에서 그 승인으로 이동
 * - 답·실패 {type:'reply'|'error', botId, runId} → 그 봇과의 대화
 * - 로그인 요청 {type:'login_request', requestId, botId} → 승인 화면에서 그 로그인 카드로 이동
 *   (server/src/modules/logins/service.ts의 loginPush)
 * - 로그인 멈춤 {type:'login_blocked', loginId, botId} → 그 봇과의 대화
 * - 브라우저 도움 요청 {type:'browser_handoff', handoffId, botId} → 승인 화면에서 그 요청 카드로 이동(사이트를 확인하고 잡게)
 *   (server/src/modules/browser/handoff.ts의 handoffPush)
 * - 묻기 카드 {type:'ask', askId, botId} → 그 봇과의 대화(카드가 대화에 뜬다, server/src/compose.ts의 askToolKit notify)
 * - 작업 결과 {type:'job', jobId, botId} → 해당 개발 작업 상세 화면
 * - 하루 한도로 예약 실행을 쉼 {type:'daily_limit'} → 사용량 화면(server/src/compose.ts의 onBlocked)
 * 이 파일은 expo-notifications를 가져오지 않는다(node --test로 시험한다).
 */
export type PushRoute =
  | { pathname: '/approvals'; params: { id: string } }
  | { pathname: '/approvals'; params: { login: string } }
  | { pathname: '/approvals'; params: { handoff: string } }
  | { pathname: '/bot/[id]'; params: { id: string } }
  | { pathname: '/dev/jobs/[id]'; params: { id: string } }
  | { pathname: '/usage' };

/** 봇 id는 서버 등록 규칙(영문 소문자·숫자·-)보다 조금 넉넉하게 받되, 경로에 이상한 글자가 들어가지 않게 한다. */
const BOT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

function positiveId(v: unknown): string | null {
  const s = typeof v === 'number' ? String(v) : v;
  if (typeof s !== 'string' || !/^\d+$/.test(s)) return null;
  const n = Number(s);
  return n > 0 && Number.isSafeInteger(n) ? String(n) : null;
}

function botId(v: unknown): string | null {
  return typeof v === 'string' && BOT_ID.test(v) ? v : null;
}

/** 알림 data → 열 화면. 모르는 종류나 모양이 맞지 않으면 null(아무 화면도 열지 않는다). */
export function routeForPush(data: unknown): PushRoute | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  if (d.type === 'job') {
    const id = positiveId(d.jobId);
    return id ? { pathname: '/dev/jobs/[id]', params: { id } } : null;
  }
  if (d.type === 'approval') {
    const id = positiveId(d.approvalId);
    return id ? { pathname: '/approvals', params: { id } } : null;
  }
  if (d.type === 'login_request') {
    const id = positiveId(d.requestId);
    return id ? { pathname: '/approvals', params: { login: id } } : null;
  }
  if (d.type === 'browser_handoff') {
    const id = positiveId(d.handoffId);
    return id ? { pathname: '/approvals', params: { handoff: id } } : null;
  }
  if (d.type === 'reply' || d.type === 'error' || d.type === 'login_blocked' || d.type === 'ask') {
    const id = botId(d.botId);
    return id ? { pathname: '/bot/[id]', params: { id } } : null;
  }
  if (d.type === 'daily_limit') return { pathname: '/usage' };
  return null;
}

/** 알림 눌림 한 건. id는 알림마다 다른 식별자(request.identifier)다. */
export type PushResponse = { id: string; data: unknown };

/**
 * 같은 알림 눌림을 두 번 처리하지 않게 한다. 앱을 알림으로 켜면 "마지막 눌림"과 눌림 이벤트가 같은 알림을 함께 알려 줄 수 있다.
 * canOpen이 false(로그인 전·온보딩 전)이면 화면을 열지 않고 처리한 것으로만 남긴다. 나중에 로그인했을 때 예전 알림이 갑자기 열리지 않게 한다.
 */
export function createResponseOpener(open: (route: PushRoute) => void) {
  const seen = new Set<string>();
  return (res: PushResponse | null, canOpen: boolean): boolean => {
    if (!res || seen.has(res.id)) return false;
    seen.add(res.id);
    if (!canOpen) return false;
    const route = routeForPush(res.data);
    if (!route) return false;
    open(route);
    return true;
  };
}
