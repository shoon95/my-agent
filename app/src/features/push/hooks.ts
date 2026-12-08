import { router } from 'expo-router';
import { useEffect } from 'react';
import { useAuth } from '@/features/auth/auth';
import { lastPushResponse, onPushResponse, pushDeps } from './device';
import { startPush } from './register';
import { createResponseOpener } from './route';

/** 앱이 살아 있는 동안 한 번 만든다. 같은 알림 눌림을 두 번 열지 않는다. */
const openPush = createResponseOpener((route) => router.push(route));

/**
 * 푸시 알림: 로그인·온보딩을 마치면 이 기기를 등록하고(앱을 열 때마다, 토큰이 바뀔 때마다),
 * 알림을 누르면 맞는 화면(승인·봇 대화)을 연다. 로그인 전에 누른 알림은 열지 않는다.
 */
export function usePush() {
  const { ready, token, onboarded } = useAuth();
  const signedIn = ready && !!token && onboarded;

  useEffect(() => {
    if (!signedIn || !token) return;
    return startPush({ token, onboarded: true }, pushDeps).stop;
  }, [signedIn, token]);

  useEffect(() => {
    if (!ready) return;
    let alive = true;
    // 앱을 켠 알림. 로그인 전이면 열지 않고 처리한 것으로만 남긴다.
    lastPushResponse()
      .then((r) => alive && openPush(r, signedIn))
      .catch(() => {});
    const off = signedIn ? onPushResponse((r) => openPush(r, true)) : () => {};
    return () => {
      alive = false;
      off();
    };
  }, [ready, signedIn]);
}
