import { useCallback, useState } from 'react';
import { useAuth } from '@/features/auth/auth';
import { useChat } from '@/features/chat/chat';
import { ApiError } from '@/shared/api/client';
import { useLoad, useReloadOnFocus } from '@/shared/useLoad';
import { type Bot, type BotInput, botsApi } from './api';
import { type BotErrors, type BotField, changedFields, saveError } from './form';

export type { Bot, BotOptions } from './api';

const NO_LOGIN = () => Promise.reject(new Error('로그인 필요'));
type SaveError = { field: BotField | null; text: string };
const toSaveError = (e: unknown, fallback: string): SaveError =>
  e instanceof ApiError ? saveError(e.code, e.message) : { field: null, text: fallback };

/** 봇 하나와 고를 수 있는 도구·모델. 다른 화면에서 돌아오면 다시 읽어, 하위 화면에서 저장한 값이 허브에 보인다. */
export function useBot(id: string) {
  const { token } = useAuth();
  const load = useCallback(async () => {
    if (!token) return NO_LOGIN();
    const [options, { bots }] = await Promise.all([botsApi.options(token), botsApi.bots(token)]);
    return { options, bot: bots.find((b) => b.id === id) ?? null };
  }, [token, id]);
  const { data, loading, failed, reload } = useLoad(load);
  useReloadOnFocus(reload);
  return {
    bot: data?.bot ?? null,
    options: data?.options ?? null,
    /** 읽기는 끝났는데 봇이 없다(지워졌거나 잘못된 주소) */
    missing: !!data && !data.bot,
    loading,
    failed,
    reload,
  };
}

/**
 * 봇 하위 화면(편집·지침·도구·고급)의 저장. 준 항목 가운데 바뀐 것만 보내고, 칸 오류(검사·서버)를 들고 있다.
 * 저장하면 봇 목록(홈·대화 머리)도 다시 읽는다.
 */
export function useBotEdit(id: string) {
  const b = useBot(id);
  const { token } = useAuth();
  const { reloadBots } = useChat();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<SaveError | null>(null);
  const [errors, setErrors] = useState<BotErrors>({});
  const [unchanged, setUnchanged] = useState(false);
  const { bot, options } = b;

  /** 검사 결과를 칸 오류로 둔다. 오류가 없으면 true */
  const check = useCallback((found: BotErrors) => {
    const next = Object.fromEntries(Object.entries(found).filter(([, v]) => v)) as BotErrors;
    setErrors(next);
    return !Object.keys(next).length;
  }, []);
  /** 칸을 고치면 그 칸 오류와 서버 오류·안내를 지운다. */
  const touch = useCallback((f: BotField) => {
    setErrors(({ [f]: _, ...rest }) => rest);
    setError(null);
    setUnchanged(false);
  }, []);

  /** 'saved': 보냄, 'same': 바뀐 것이 없어 보내지 않음(unchanged가 켜짐), null: 실패(error에 까닭) */
  const save = useCallback(
    async (patch: Partial<BotInput>): Promise<'saved' | 'same' | null> => {
      if (!token || !bot || !options || saving) return null;
      const changed = changedFields(bot, patch, options);
      if (!Object.keys(changed).length) {
        setUnchanged(true);
        return 'same';
      }
      setSaving(true);
      setError(null);
      try {
        await botsApi.updateBot(token, bot.id, changed);
        void reloadBots();
        return 'saved';
      } catch (e) {
        setError(toSaveError(e, '저장하지 못했어요. 다시 눌러 주세요.'));
        return null;
      } finally {
        setSaving(false);
      }
    },
    [token, bot, options, saving, reloadBots],
  );

  return {
    ...b,
    save,
    saving,
    check,
    touch,
    unchanged,
    fieldError: (f: BotField) => errors[f] ?? (error?.field === f ? error.text : null),
    /** 칸에 붙지 않는 서버 오류 */
    formError: error && !error.field ? error.text : null,
  };
}

/**
 * 봇을 새로 만드는 요청(만들기·복제) 하나. 한 번에 하나만 보내고, 성공하면 봇 목록(홈·대화 머리)을 읽은 뒤 결과를 준다.
 * 실패하면 null(error에 까닭).
 */
function useBotRequest<A, R>(send: (token: string, arg: A) => Promise<R>, fallback: string) {
  const { token } = useAuth();
  const { reloadBots } = useChat();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SaveError | null>(null);
  const run = useCallback(
    async (arg: A): Promise<R | null> => {
      if (!token || busy) return null;
      setBusy(true);
      setError(null);
      try {
        const res = await send(token, arg);
        await reloadBots();
        return res;
      } catch (e) {
        setError(toSaveError(e, fallback));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [token, busy, send, fallback, reloadBots],
  );
  const clearError = useCallback(() => setError(null), []);
  return { run, busy, error, clearError };
}

const createBot = (token: string, input: BotInput) => botsApi.create(token, input).then((r) => r.bot);

/** 새 봇 만들기. 이름이 겹치면(409) 오류가 이름 칸에 붙는다. */
export function useCreateBot() {
  const r = useBotRequest(createBot, '만들지 못했어요. 다시 눌러 주세요.');
  return { create: r.run, creating: r.busy, error: r.error, clearError: r.clearError };
}

/** 봇을 새 이름으로 복제한다. 성공하면 새 봇과 옮긴 예약 수. */
export function useCloneBot(bot: Bot) {
  const send = useCallback((token: string, name: string) => botsApi.clone(token, bot.id, name), [bot.id]);
  const r = useBotRequest(send, '복제하지 못했어요. 다시 눌러 주세요.');
  return { clone: r.run, cloning: r.busy, error: r.error?.text ?? null, clearError: r.clearError };
}
