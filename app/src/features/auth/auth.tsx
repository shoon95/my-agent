import Constants from 'expo-constants';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Platform } from 'react-native';
import { pushApi } from '@/features/push/api';
import { type AuthResult, authApi, type User } from './api';
import { endServerSession, parseSavedUser, shouldDropToken, userKey } from './session';
import { storage } from './storage';

const TOKEN_KEY = 'session_token';
/** 마지막 회원 정보. 서버에 못 닿을 때도 회원별 온보딩 여부를 읽을 수 있게 토큰과 함께 둔다. */
const USER_KEY = 'session_user';

type AuthState = {
  ready: boolean;
  token: string | null;
  user: User | null;
  onboarded: boolean;
  avatarColor: string | null;
  signIn: (r: AuthResult) => Promise<void>;
  signOut: () => Promise<void>;
  finishOnboarding: (avatarColor: string) => Promise<void>;
  /** 비서 얼굴 색을 바꾼다(이 기기에 저장). */
  setAvatar: (avatarColor: string) => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);

/** 서버에 알려 줄 이 기기 이름. 로그인한 기기 목록에 보인다. */
export function deviceName(): string {
  return Constants.deviceName ?? `${Platform.OS} 기기`;
}

/** 로그인 세션 토큰은 기기의 보안 저장소에만 둔다(웹 확인용 빌드는 브라우저 저장소). */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [onboarded, setOnboarded] = useState(false);
  const [avatarColor, setAvatarColor] = useState<string | null>(null);

  /** 회원별 온보딩 여부·얼굴 색을 읽는다. */
  const loadUserPrefs = useCallback(async (u: User | null) => {
    if (!u) {
      setOnboarded(false);
      setAvatarColor(null);
      return;
    }
    setOnboarded((await storage.get(userKey('onboarded', u.id))) === '1');
    setAvatarColor(await storage.get(userKey('assistant_avatar', u.id)));
  }, []);

  useEffect(() => {
    (async () => {
      const saved = await storage.get(TOKEN_KEY);
      if (saved) {
        try {
          const me = (await authApi.me(saved)).user;
          await storage.set(USER_KEY, JSON.stringify(me));
          setUser(me);
          await loadUserPrefs(me);
          setToken(saved);
        } catch (e) {
          // 세션이 끝났으면(401) 다시 로그인한다. 서버에 못 닿으면 마지막 회원 정보로 일단 들어간다.
          if (shouldDropToken(e)) {
            await storage.remove(TOKEN_KEY);
            await storage.remove(USER_KEY);
          } else {
            const cached = parseSavedUser(await storage.get(USER_KEY));
            setUser(cached);
            await loadUserPrefs(cached);
            setToken(saved);
          }
        }
      }
      setReady(true);
    })();
  }, [loadUserPrefs]);

  const signIn = useCallback(
    async (r: AuthResult) => {
      await storage.set(TOKEN_KEY, r.token);
      await storage.set(USER_KEY, JSON.stringify(r.user));
      setUser(r.user);
      await loadUserPrefs(r.user);
      setToken(r.token);
    },
    [loadUserPrefs],
  );

  const signOut = useCallback(async () => {
    // 세션 토큰이 아직 유효할 때 이 기기의 푸시를 끄고 로그아웃한다. 실패해도 기기의 세션은 지운다.
    await endServerSession(token, [pushApi.unregister, authApi.logout]);
    await storage.remove(TOKEN_KEY);
    await storage.remove(USER_KEY);
    setToken(null);
    setUser(null);
    await loadUserPrefs(null);
  }, [token, loadUserPrefs]);

  const finishOnboarding = useCallback(
    async (color: string) => {
      if (user) {
        await storage.set(userKey('assistant_avatar', user.id), color);
        await storage.set(userKey('onboarded', user.id), '1');
      }
      setAvatarColor(color);
      setOnboarded(true);
    },
    [user],
  );

  const setAvatar = useCallback(
    async (color: string) => {
      if (user) await storage.set(userKey('assistant_avatar', user.id), color);
      setAvatarColor(color);
    },
    [user],
  );

  const value = useMemo(
    () => ({ ready, token, user, onboarded, avatarColor, signIn, signOut, finishOnboarding, setAvatar }),
    [ready, token, user, onboarded, avatarColor, signIn, signOut, finishOnboarding, setAvatar],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(AuthContext);
  if (!v) throw new Error('AuthProvider 밖에서 useAuth를 썼어요.');
  return v;
}
