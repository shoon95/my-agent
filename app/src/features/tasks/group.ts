import type { Task } from '../chat/api';

export const TASK_STATUS_LABEL: Record<Task['status'], string> = {
  running: '진행 중',
  waiting_approval: '승인 기다리는 중',
  done: '끝남',
  failed: '실패',
};

const finished = (t: Task) => t.status === 'done' || t.status === 'failed';

/**
 * REST로 읽은 할 일에 이벤트로 받은 할 일을 겹친다. 같은 할 일이면 끝난 쪽을 쓰고(끝난 할 일은 다시
 * 진행 중이 되지 않는다), 둘 다 끝났거나 둘 다 진행 중이면 더 나중에 바뀐 쪽을 쓴다.
 */
export function mergeTasks(rest: Task[], live: Task[]): Task[] {
  const rank = (t: Task) => (finished(t) ? 1 : 0);
  const byId = new Map<number, Task>();
  for (const t of [...rest, ...live]) {
    const prev = byId.get(t.id);
    if (!prev || rank(t) > rank(prev) || (rank(t) === rank(prev) && t.updatedAt >= prev.updatedAt)) byId.set(t.id, t);
  }
  return [...byId.values()];
}

/** 진행 중(진행·승인 대기)은 최근에 맡긴 것부터, 끝남(끝남·실패)은 최근에 끝난 것부터 */
export function groupTasks(tasks: Task[]): { active: Task[]; done: Task[] } {
  const active = tasks.filter((t) => !finished(t)).sort((x, y) => y.createdAt - x.createdAt || y.id - x.id);
  const done = tasks.filter(finished).sort((x, y) => y.updatedAt - x.updatedAt || y.id - x.id);
  return { active, done };
}

export type TaskListRow =
  | { kind: 'header'; key: string; title: string; count: number }
  | { kind: 'empty'; key: string; text: string }
  | { kind: 'task'; key: string; task: Task };

/** 할 일 화면 목록: 진행 중, 끝남 순서. 비어 있는 묶음에는 안내 줄을 넣는다. */
export function taskRows(groups: { active: Task[]; done: Task[] }): TaskListRow[] {
  const item = (t: Task): TaskListRow => ({ kind: 'task', key: `t-${t.id}`, task: t });
  const empty = (key: string, text: string): TaskListRow[] => [{ kind: 'empty', key, text }];
  return [
    { kind: 'header', key: 'h-active', title: '진행 중', count: groups.active.length },
    ...(groups.active.length ? groups.active.map(item) : empty('e-active', '지금 하고 있는 일이 없어요.')),
    { kind: 'header', key: 'h-done', title: '끝남', count: groups.done.length },
    ...(groups.done.length
      ? groups.done.map(item)
      : empty('e-done', '끝난 일이 아직 없어요. 비서가 조사나 코드를 다른 봇에게 맡기면 여기에 쌓여요.')),
  ];
}
