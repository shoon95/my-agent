import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/features/auth/auth';
import { ApiError } from '@/shared/api/client';
import { useLoad, useReloadOnFocus } from '@/shared/useLoad';
import { type Settings, settingsApi } from './api';

export type { Settings };

/** 회원 설정(조용한 시간, 하루 먼저 말 걸기 상한). 저장하면 서버가 돌려준 값을 보인다. */
export function useSettings() {
  const { token } = useAuth();
  const load = useCallback(
    () => (token ? settingsApi.get(token).then((r) => r.settings) : Promise.reject(new Error('로그인 필요'))),
    [token],
  );
  const { data, loading, failed, reload } = useLoad(load);
  useReloadOnFocus(reload);
  const [saved, setSaved] = useState<Settings | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setSaved(null), [data]);

  /** 저장했으면 true */
  const save = useCallback(
    async (s: Settings) => {
      if (!token || saving) return false;
      setSaving(true);
      setError(null);
      try {
        setSaved((await settingsApi.update(token, s)).settings);
        return true;
      } catch (e) {
        setError(e instanceof ApiError ? e.message : '저장하지 못했어요. 다시 눌러 주세요.');
        return false;
      } finally {
        setSaving(false);
      }
    },
    [token, saving],
  );
  return { settings: saved ?? data, loading, failed, reload, save, saving, error };
}
