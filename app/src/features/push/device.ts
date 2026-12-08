import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { storage } from '@/features/auth/storage';
import { pushApi } from './api';
import { onceLogger, type PushDeps } from './register';
import type { PushResponse } from './route';

/** 웹(개발 확인용)에서는 푸시를 쓰지 않는다. */
export const pushSupported = Platform.OS !== 'web';

const ASKED_KEY = 'push_permission_asked';
const CHANNEL_ID = 'default';

if (pushSupported) {
  // 앱을 보고 있을 때 온 알림도 배너로 보인다. 서버는 답·실패 알림을 앱이 이벤트 채널에 붙어 있지 않을 때만 보내므로
  // (server/src/modules/push/service.ts의 pushFor), 앱이 열려 있을 때 오는 알림은 대부분 승인 요청이다. 종류를 나누지 않고 모두 보인다.
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

const log = onceLogger((m) => console.warn(m));

/** 실제 기기 기능을 registerPush에 넘기는 연결 */
export const pushDeps: PushDeps & { onTokenChange: (cb: () => void) => () => void } = {
  platform: Platform.OS,
  // EAS 설정 전에는 비어 있다. 지어내지 않고 비어 있으면 등록을 건너뛴다.
  projectId: Constants.easConfig?.projectId ?? Constants.expoConfig?.extra?.eas?.projectId,
  prepare: async () => {
    // 안드로이드 13 이상은 채널이 있어야 권한 창이 뜬다. Expo 푸시는 channelId가 없으면 'default'로 온다.
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
        name: '기본 알림',
        importance: Notifications.AndroidImportance.HIGH,
      });
    }
  },
  getPermission: () => Notifications.getPermissionsAsync(),
  requestPermission: () => Notifications.requestPermissionsAsync(),
  askedBefore: async () => (await storage.get(ASKED_KEY)) === '1',
  markAsked: () => storage.set(ASKED_KEY, '1'),
  getPushToken: async (projectId) => (await Notifications.getExpoPushTokenAsync({ projectId })).data,
  putToken: (session, pushToken) => pushApi.register(session, pushToken),
  log,
  // 기기 토큰(FCM·APNs)이 바뀌면 Expo 토큰도 다시 받아 등록한다.
  onTokenChange: (cb) => {
    const sub = Notifications.addPushTokenListener(() => cb());
    return () => sub.remove();
  },
};

function toResponse(r: Notifications.NotificationResponse | null): PushResponse | null {
  if (!r) return null;
  return { id: r.notification.request.identifier, data: r.notification.request.content.data };
}

/** 앱을 켠 알림(앱이 꺼져 있을 때 누른 것) */
export async function lastPushResponse(): Promise<PushResponse | null> {
  if (!pushSupported) return null;
  return toResponse(await Notifications.getLastNotificationResponseAsync());
}

/** 앱이 켜져 있는 동안 누른 알림 */
export function onPushResponse(cb: (r: PushResponse) => void): () => void {
  if (!pushSupported) return () => {};
  const sub = Notifications.addNotificationResponseReceivedListener((r) => {
    const res = toResponse(r);
    if (res) cb(res);
  });
  return () => sub.remove();
}
