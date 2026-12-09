import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/features/auth/auth';
import { botsApi } from '@/features/bots/api';
import { useChat } from '@/features/chat/chat';
import { devApi } from '@/features/dev/api';
import { ApiError } from '@/shared/api/client';
import { useLoad, useReloadOnFocus } from '@/shared/useLoad';
import { type GithubInfo, githubApi, type PrDigestResult } from './api';
import { cleanToken, prDigestError, prDigestSetup, tokenError } from './form';

const NO_LOGIN = () => Promise.reject(new Error('로그인 필요'));
type Action = 'save' | 'remove';

/**
 * GitHub 토큰 상태 읽기·넣기·지우기. 저장하면 서버가 돌려준 상태(값 없음)로 바로 바꾼다.
 * 다른 화면에서 돌아오면 다시 읽는다(연결 목록의 GitHub 줄도 이것을 쓴다).
 */
export function useGithubToken() {
  const { token } = useAuth();
  const load = useCallback(() => (token ? githubApi.info(token) : NO_LOGIN()), [token]);
  const l = useLoad(load);
  useReloadOnFocus(l.reload);
  const [saved, setSaved] = useState<GithubInfo | null>(null);
  useEffect(() => setSaved(null), [l.data]);
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState<{ at: Action; field: 'token' | null; text: string } | null>(null);

  const run = async (at: Action, fn: (t: string) => Promise<GithubInfo>, fallback: string) => {
    if (!token || busy) return false;
    setBusy(at);
    setError(null);
    try {
      setSaved(await fn(token));
      return true;
    } catch (e) {
      // 입력 칸 오류로 나누는 것은 저장 때만이다(지우기 화면에는 입력 칸이 없다).
      const known = e instanceof ApiError ? (at === 'save' ? tokenError(e.code, e.message) : { field: null, text: e.message }) : null;
      setError({ at, ...(known ?? { field: null, text: fallback }) });
      return false;
    } finally {
      setBusy(null);
    }
  };

  return {
    info: saved ?? l.data,
    failed: l.failed,
    reload: l.reload,
    busy,
    error,
    clearError: useCallback(() => setError(null), []),
    save: (value: string) => run('save', (t) => githubApi.setToken(t, cleanToken(value)), '저장하지 못했어요. 다시 눌러 주세요.'),
    remove: () => run('remove', githubApi.removeToken, '지우지 못했어요. 다시 눌러 주세요.'),
  };
}

/**
 * PR 정리 봇 만들기: 토큰 상태·프로젝트·봇 목록을 읽어 만들기 전 할 일을 정하고, 만들기를 보낸다.
 * 토큰·프로젝트 화면에 다녀오면 다시 읽는다.
 */
export function usePrDigest() {
  const { token } = useAuth();
  const load = useCallback(async () => {
    if (!token) return NO_LOGIN();
    const [info, { projects }, { bots }] = await Promise.all([githubApi.info(token), devApi.projects(token), botsApi.bots(token)]);
    return prDigestSetup({ info, projects, bots });
  }, [token]);
  const l = useLoad(load);
  useReloadOnFocus(l.reload);
  const { reloadBots } = useChat();
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<{ exists: boolean; text: string } | null>(null);

  async function create(): Promise<PrDigestResult | null> {
    if (!token || creating) return null;
    setCreating(true);
    setError(null);
    try {
      const made = await githubApi.createPrDigest(token);
      // 홈·허브가 새 봇 이름을 바로 알도록 앱 전체 봇 목록을 다시 읽는다(일반 봇 만들기와 같다).
      await reloadBots();
      return made;
    } catch (e) {
      setError(e instanceof ApiError ? prDigestError(e.code, e.message) : { exists: false, text: '만들지 못했어요. 다시 눌러 주세요.' });
      return null;
    } finally {
      setCreating(false);
    }
  }

  return { setup: l.data, failed: l.failed, reload: l.reload, create, creating, error };
}
