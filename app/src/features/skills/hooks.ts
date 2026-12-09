import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/features/auth/auth';
import { ApiError } from '@/shared/api/client';
import { useLoad, useReloadOnFocus } from '@/shared/useLoad';
import { type Skill, type SkillInput, type SkillSummary, skillsApi } from './api';
import { changedSkill, type SkillField, saveError, toggleBot } from './form';

export type { Skill, SkillSummary };

const NO_LOGIN = () => Promise.reject(new Error('로그인 필요'));
type SaveError = { field: SkillField | null; text: string };
const toSaveError = (e: unknown, fallback: string): SaveError =>
  e instanceof ApiError ? saveError(e.code, e.message) : { field: null, text: fallback };

/**
 * 스킬 목록과 봇별 켜기·끄기. 다른 화면에서 돌아오면 다시 읽는다.
 * 켜기·끄기는 그 스킬의 botIds를 통째로 보낸다. 보내는 동안은 누른 값으로 보이고, 끝나면 서버가 돌려준 값으로 바꾼다.
 */
export function useSkillList() {
  const { token } = useAuth();
  const load = useCallback(() => (token ? skillsApi.list(token).then((r) => r.skills) : NO_LOGIN()), [token]);
  const { data, loading, failed, reload } = useLoad(load);
  useReloadOnFocus(reload);
  const [saved, setSaved] = useState<Record<number, SkillSummary>>({});
  const [pending, setPending] = useState<Record<number, string[]>>({});
  const [errors, setErrors] = useState<Record<number, string>>({});
  const inflight = useRef(new Set<number>());
  useEffect(() => setSaved({}), [data]);

  const apply = useCallback(
    (s: SkillSummary): SkillSummary => {
      const cur = saved[s.id] ?? s;
      return { ...cur, botIds: pending[s.id] ?? cur.botIds };
    },
    [saved, pending],
  );
  const skills = useMemo(() => data?.map(apply) ?? null, [data, apply]);

  /** skill을 botId에게 켜거나 끈다. 같은 스킬을 보내는 중이면 무시한다. */
  const toggle = useCallback(
    async (skill: SkillSummary, botId: string, on: boolean) => {
      if (!token || inflight.current.has(skill.id)) return;
      const botIds = toggleBot(skill.botIds, botId, on);
      inflight.current.add(skill.id);
      setPending((p) => ({ ...p, [skill.id]: botIds }));
      setErrors(({ [skill.id]: _, ...rest }) => rest);
      try {
        const { skill: next } = await skillsApi.update(token, skill.id, { botIds });
        setSaved((s) => ({ ...s, [skill.id]: next }));
      } catch (e) {
        setErrors((x) => ({ ...x, [skill.id]: e instanceof ApiError ? e.message : '바꾸지 못했어요. 다시 눌러 주세요.' }));
      } finally {
        inflight.current.delete(skill.id);
        setPending(({ [skill.id]: _, ...rest }) => rest);
      }
    },
    [token],
  );

  /** loaded: 서버에서 읽은 그대로(누른 값을 덮지 않음). 줄 순서를 정할 때 쓴다. */
  return { skills, loaded: data, loading, failed, reload, toggle, pending, errors };
}

/**
 * 스킬 하나 보기·고치기·지우기(id가 null이면 새 스킬 만들기). 고칠 때는 바뀐 항목만 보낸다.
 * 칸에 붙는 서버 오류(이름 겹침 등)는 error.field에 있다.
 */
export function useSkill(id: number | null) {
  const { token } = useAuth();
  const load = useCallback(async () => {
    if (id === null) return { skill: null };
    if (!token) return NO_LOGIN();
    try {
      return { skill: (await skillsApi.get(token, id)).skill as Skill | null };
    } catch (e) {
      // 지워졌거나 남의 스킬이면 404: 실패가 아니라 "없는 스킬"로 보인다.
      if (e instanceof ApiError && e.status === 404) return { skill: null };
      throw e;
    }
  }, [token, id]);
  const { data, loading, failed, reload } = useLoad(load);
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const [error, setError] = useState<SaveError | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const base = data?.skill ?? null;

  /** 'saved': 보냄, 'same': 바뀐 것이 없어 보내지 않음, null: 실패(error에 까닭) */
  const save = useCallback(
    async (input: SkillInput): Promise<'saved' | 'same' | null> => {
      if (!token || busy) return null;
      const patch = base ? changedSkill(base, input) : null;
      if (patch && !Object.keys(patch).length) return 'same';
      setBusy('save');
      setError(null);
      try {
        if (base && patch) await skillsApi.update(token, base.id, patch);
        else await skillsApi.create(token, input);
        return 'saved';
      } catch (e) {
        setError(toSaveError(e, '저장하지 못했어요. 다시 눌러 주세요.'));
        return null;
      } finally {
        setBusy(null);
      }
    },
    [token, busy, base],
  );

  /** 지웠으면 true */
  const remove = useCallback(async () => {
    if (!token || !base || busy) return false;
    setBusy('remove');
    setRemoveError(null);
    try {
      await skillsApi.remove(token, base.id);
      return true;
    } catch (e) {
      setRemoveError(e instanceof ApiError ? e.message : '지우지 못했어요. 다시 눌러 주세요.');
      return false;
    } finally {
      setBusy(null);
    }
  }, [token, base, busy]);

  const clearError = useCallback(() => setError(null), []);
  return {
    skill: base,
    /** 읽기는 끝났는데 스킬이 없다(지워졌거나 잘못된 주소) */
    missing: id !== null && !!data && !data.skill,
    loading: id !== null && loading,
    failed,
    reload,
    save,
    remove,
    busy,
    error,
    clearError,
    removeError,
  };
}
