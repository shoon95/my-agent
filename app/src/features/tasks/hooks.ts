import { useCallback, useMemo } from 'react';
import { useAuth } from '@/features/auth/auth';
import { chatApi } from '@/features/chat/api';
import { useChat } from '@/features/chat/chat';
import { useLoad } from '@/shared/useLoad';
import { groupTasks, mergeTasks } from './group';

/**
 * 할 일 화면: 최근 할 일 100개를 읽고, 그 뒤 이벤트로 바뀐 할 일을 겹친다.
 * 이벤트 채널이 놓친 것이 있어 reset되면(epoch가 오르면) 다시 읽는다.
 */
export function useTaskList() {
  const { token } = useAuth();
  const { state } = useChat();
  // epoch는 load 안에서 쓰지 않지만, 바뀌면 load가 새로 만들어져 다시 읽는다.
  const load = useCallback(
    () => (token ? chatApi.tasks(token, undefined, 100).then((r) => r.tasks) : Promise.reject(new Error('로그인 필요'))),
    [token, state.epoch],
  );
  const { data, ...rest } = useLoad(load);
  const groups = useMemo(() => {
    if (!data) return null;
    return groupTasks(mergeTasks(data, Object.values(state.threads).flatMap((t) => Object.values(t.tasks))));
  }, [data, state.threads]);
  return { groups, ...rest };
}
