import Constants from 'expo-constants';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Platform } from 'react-native';
import { ApiError, type AuthResult, api, type User } from './api';
import { storage } from './storage';

const TOKEN_KEY = 'session_token';
const ONBOARDED_KEY = 'onboarded';
const AVATAR_KEY = 'assistant_avatar';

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

  useEffect(() => {
    (async () => {
      const saved = await storage.get(TOKEN_KEY);
      setOnboarded((await storage.get(ONBOARDED_KEY)) === '1');
      setAvatarColor(await storage.get(AVATAR_KEY));
      if (saved) {
        try {
          setUser((await api.me(saved)).user);
          setToken(saved);
        } catch (e) {
          // 세션이 끝났으면(401) 다시 로그인한다. 서버에 못 닿으면 토큰을 남겨 두고 일단 들어간다.
          if (e instanceof ApiError && e.status === 401) await storage.remove(TOKEN_KEY);
          else setToken(saved);
        }
      }
      setReady(true);
    })();
  }, []);

  const signIn = useCallback(async (r: AuthResult) => {
    await storage.set(TOKEN_KEY, r.token);
    setUser(r.user);
    setToken(r.token);
  }, []);

  const signOut = useCallback(async () => {
    if (token) await api.logout(token).catch(() => {});
    await storage.remove(TOKEN_KEY);
    setToken(null);
    setUser(null);
  }, [token]);

  const finishOnboarding = useCallback(async (color: string) => {
    await storage.set(AVATAR_KEY, color);
    await storage.set(ONBOARDED_KEY, '1');
    setAvatarColor(color);
    setOnboarded(true);
  }, []);

  const setAvatar = useCallback(async (color: string) => {
    await storage.set(AVATAR_KEY, color);
    setAvatarColor(color);
  }, []);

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
