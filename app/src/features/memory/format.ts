import { formatWhen } from '../../shared/format.ts';
import type { Memory } from './api';

const CATEGORY_LABEL: Record<string, string> = {
  profile: '나에 대해',
  preference: '취향',
  schedule: '일정',
  project: '진행 중인 일',
  relationship: '주변 사람',
  other: '기타',
};

/** 기억 종류 이름. 모르는 종류는 "기타" */
export function categoryLabel(category: string): string {
  return CATEGORY_LABEL[category] ?? CATEGORY_LABEL.other;
}

/** 화면에 보일 기억: 지운 것을 빼고 최근에 기억하거나 고친 것부터 */
export function visibleMemories(list: Memory[], removed: ReadonlySet<number>): Memory[] {
  return list.filter((m) => !removed.has(m.id)).sort((a, b) => b.updatedAt - a.updatedAt || b.id - a.id);
}

/** 언제 기억했는지. 대화로 고친 적이 있으면 고친 때를 보인다. */
export function memoryWhen(m: Memory, now: number): string {
  return m.updatedAt > m.createdAt ? `${formatWhen(m.updatedAt, now)} 고침` : `${formatWhen(m.createdAt, now)} 기억`;
}
