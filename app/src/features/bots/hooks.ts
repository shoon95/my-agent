import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/features/auth/auth';
import { useChat } from '@/features/chat/chat';
import { ApiError } from '@/shared/api/client';
import { useLoad } from '@/shared/useLoad';
import { type Bot, type BotInput, botsApi } from './api';
import { type BotField, changedFields, saveError } from './form';

export type { Bot } from './api';

const NO_LOGIN = () => Promise.reject(new Error('로그인 필요'));

/**
 * 봇 만들기(id 없음)·고치기. 고를 수 있는 도구·모델과 고칠 봇을 함께 읽는다(고칠 봇이 없으면 bot이 null).
 * 고칠 때는 바뀐 항목만 보내고, 저장하면 서버가 돌려준 봇을 기준으로 삼는다. 봇 목록(홈·대화 머리)도 다시 읽는다.
 */
export function useBotForm(id: string | null) {
  const { token } = useAuth();
  const { reloadBots } = useChat();
  const load = useCallback(async () => {
    if (!token) return NO_LOGIN();
    const [options, bot] = await Promise.all([
      botsApi.options(token),
      id === null ? null : botsApi.bots(token).then((r) => r.bots.find((b) => b.id === id) ?? null),
    ]);
    return { options, bot };
  }, [token, id]);
  const { data, loading, failed, reload } = useLoad(load);
  const [saved, setSaved] = useState<Bot | null>(null);
  useEffect(() => setSaved(null), [data]);
  const base = saved ?? data?.bot ?? null;

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ field: BotField | null; text: string } | null>(null);
  const [cloning, setCloning] = useState(false);
  const [cloneError, setCloneError] = useState<string | null>(null);

  /** 저장한 봇과 실제로 보냈는지. 실패하면 null(error에 까닭). */
  const save = useCallback(
    async (input: BotInput): Promise<{ bot: Bot; sent: boolean } | null> => {
      if (!token || !data || saving) return null;
      setSaving(true);
      setError(null);
      try {
        if (base) {
          const patch = changedFields(base, input, data.options);
          if (!Object.keys(patch).length) return { bot: base, sent: false };
          const { bot } = await botsApi.updateBot(token, base.id, patch);
          setSaved(bot);
          void reloadBots();
          return { bot, sent: true };
        }
        const { bot } = await botsApi.create(token, input);
        // 새 봇 대화로 가기 전에 목록을 읽어 두어야 대화 머리에 이름이 바로 보인다.
        await reloadBots();
        return { bot, sent: true };
      } catch (e) {
        setError(e instanceof ApiError ? saveError(e.code, e.message) : { field: null, text: '저장하지 못했어요. 다시 눌러 주세요.' });
        return null;
      } finally {
        setSaving(false);
      }
    },
    [token, data, saving, base, reloadBots],
  );

  /** 이 봇을 새 이름으로 복제한다. 성공하면 새 봇과 옮긴 예약 수. */
  const clone = useCallback(
    async (name: string) => {
      if (!token || !base || cloning) return null;
      setCloning(true);
      setCloneError(null);
      try {
        const res = await botsApi.clone(token, base.id, name);
        await reloadBots();
        return res;
      } catch (e) {
        setCloneError(e instanceof ApiError ? saveError(e.code, e.message).text : '복제하지 못했어요. 다시 눌러 주세요.');
        return null;
      } finally {
        setCloning(false);
      }
    },
    [token, base, cloning, reloadBots],
  );

  const clearError = useCallback(() => setError(null), []);
  const clearCloneError = useCallback(() => setCloneError(null), []);
  return {
    options: data?.options ?? null,
    bot: base,
    /** 읽기는 끝났는데 고칠 봇이 없다(지워졌거나 잘못된 주소) */
    missing: id !== null && !!data && !data.bot,
    loading,
    failed,
    reload,
    save,
    saving,
    error,
    clearError,
    clone,
    cloning,
    cloneError,
    clearCloneError,
  };
}
