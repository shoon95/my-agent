/**
 * 이 기기를 푸시 알림 받을 곳으로 서버에 등록하는 순서. 기기 기능(권한, 토큰)은 PushDeps로 받아서
 * 이 파일은 expo-notifications 없이 node --test로 시험한다. 실제 연결은 device.ts에 있다.
 */
export type Permission = { granted: boolean; canAskAgain: boolean };

export type PushDeps = {
  /** 'ios' | 'android' | 'web' 등 */
  platform: string;
  /** Expo 푸시 토큰을 받는 데 필요한 EAS 프로젝트 id. 없으면 등록하지 않는다. */
  projectId: string | null | undefined;
  /** 권한을 묻기 전에 할 준비(안드로이드 알림 채널 만들기 등) */
  prepare: () => Promise<void>;
  getPermission: () => Promise<Permission>;
  requestPermission: () => Promise<Permission>;
  /** 이 기기에서 권한을 이미 한 번 물었는지. 거절했으면 앱을 열 때마다 다시 묻지 않는다. */
  askedBefore: () => Promise<boolean>;
  markAsked: () => Promise<void>;
  getPushToken: (projectId: string) => Promise<string>;
  /** PUT /v1/push-token */
  putToken: (session: string, pushToken: string) => Promise<unknown>;
  log: (message: string) => void;
};

export type Session = { token: string | null; onboarded: boolean };

export type RegisterResult = 'signed_out' | 'unsupported' | 'no_project' | 'stopped' | 'denied' | 'failed' | 'registered';

/**
 * 로그인·온보딩을 마친 기기에서 권한을 확인하고 Expo 푸시 토큰을 서버에 등록한다. 실패해도 오류를 던지지 않는다.
 * active가 false가 되면(기다리는 사이 로그아웃 등) 그 뒤 단계(권한 묻기, 토큰 받기, 서버 등록)를 하지 않고 끝낸다.
 */
export async function registerPush(session: Session, deps: PushDeps, active: () => boolean = () => true): Promise<RegisterResult> {
  if (!session.token || !session.onboarded) return 'signed_out';
  if (deps.platform === 'web') return 'unsupported';
  if (!deps.projectId) {
    // 토큰을 받을 수 없으니 권한도 묻지 않는다(쓸모없는 권한 창을 띄우지 않는다).
    deps.log('푸시 알림 등록을 건너뜁니다: EAS projectId가 없어요(app.json의 extra.eas.projectId). EAS 설정 뒤에 켜집니다.');
    return 'no_project';
  }
  try {
    await deps.prepare();
    let perm = await deps.getPermission();
    if (!active()) return 'stopped';
    if (!perm.granted && perm.canAskAgain && !(await deps.askedBefore())) {
      if (!active()) return 'stopped';
      await deps.markAsked();
      perm = await deps.requestPermission();
    }
    if (!perm.granted) return 'denied';
    if (!active()) return 'stopped';
    const pushToken = await deps.getPushToken(deps.projectId);
    if (!active()) return 'stopped';
    await deps.putToken(session.token, pushToken);
    return 'registered';
  } catch (e) {
    deps.log(`푸시 알림을 등록하지 못했어요: ${e instanceof Error ? e.message : String(e)}`);
    return 'failed';
  }
}

/**
 * 등록을 시작하고, 기기 푸시 토큰이 바뀌면 다시 등록한다. 돌려준 함수로 멈춘다(로그아웃·화면 정리 때).
 * 멈춘 뒤에는 토큰이 바뀌어도 등록하지 않는다.
 */
export function startPush(
  session: Session,
  deps: PushDeps & { onTokenChange: (cb: () => void) => () => void },
): { done: Promise<RegisterResult>; stop: () => void } {
  let active = true;
  // 멈춘 뒤(로그아웃 중 등)에는 권한을 묻거나 토큰을 받거나 보내지 않는다.
  const isActive = () => active;
  const done = registerPush(session, deps, isActive);
  const unsubscribe = done.then((r) =>
    r === 'registered' && active ? deps.onTokenChange(() => void registerPush(session, deps, isActive)) : () => {},
  );
  return {
    done,
    stop: () => {
      active = false;
      void unsubscribe.then((off) => off());
    },
  };
}

/** 같은 문구는 한 번만 남기는 로그(앱을 다시 그릴 때마다 같은 안내가 쌓이지 않게) */
export function onceLogger(log: (message: string) => void): (message: string) => void {
  const seen = new Set<string>();
  return (message) => {
    if (seen.has(message)) return;
    seen.add(message);
    log(message);
  };
}
