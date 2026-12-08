import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

/**
 * 세션 토큰 같은 값을 기기에 저장한다. 폰은 기기 보안 저장소(SecureStore),
 * 웹(개발 확인용)은 SecureStore가 없어서 브라우저 저장소를 쓴다.
 */
export const storage = {
  get: async (key: string): Promise<string | null> =>
    Platform.OS === 'web' ? globalThis.localStorage?.getItem(key) ?? null : SecureStore.getItemAsync(key),
  set: async (key: string, value: string): Promise<void> => {
    if (Platform.OS === 'web') globalThis.localStorage?.setItem(key, value);
    else await SecureStore.setItemAsync(key, value);
  },
  remove: async (key: string): Promise<void> => {
    if (Platform.OS === 'web') globalThis.localStorage?.removeItem(key);
    else await SecureStore.deleteItemAsync(key);
  },
};
