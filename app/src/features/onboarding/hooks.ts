import { useEffect, useState } from 'react';
import { useAuth } from '@/features/auth/auth';
import { botsApi } from '@/features/bots/api';
import { ApiError } from '@/shared/api/client';
import { AVATAR_COLORS } from '@/shared/ui/theme';
import { savedAssistantName } from './name';

/** 온보딩: 비서 이름과 얼굴 색을 고르고 저장한다. */
export function useOnboarding() {
  const { token, user, finishOnboarding } = useAuth();
  const [name, setName] = useState('');
  const [color, setColor] = useState<string>(AVATAR_COLORS[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 다른 기기에서 이미 이름을 정했으면 그 이름을 먼저 채워 둔다(새 기기에서 덮어쓰지 않게).
  useEffect(() => {
    if (!token) return;
    botsApi
      .bots(token)
      .then(({ bots }) => {
        const current = savedAssistantName(bots);
        if (current) setName((n) => n || current);
      })
      .catch(() => {});
  }, [token]);

  async function done() {
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      // 비서 이름은 서버에 저장해서 다른 기기에서도 같게 보인다. 비워 두면 서버에 있는 이름을 그대로 둔다.
      if (name.trim()) await botsApi.updateBot(token, 'assistant', { name: name.trim() });
      await finishOnboarding(color);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '저장하지 못했어요.');
    } finally {
      setBusy(false);
    }
  }

  return { userName: user?.name ?? null, name, setName, color, setColor, busy, error, done };
}
