import { clock } from '../../shared/format.ts';
import type { Routine, RoutineKind, RoutineRun, RoutineRunStatus, Schedule } from './api';

/** 요일 칩 순서(월요일부터). 값은 서버 규칙대로 0=일요일 */
export const WEEK = [1, 2, 3, 4, 5, 6, 0] as const;
export const DAY_LABEL = ['일', '월', '화', '수', '목', '금', '토'] as const;

export const KIND_LABEL: Record<RoutineKind, string> = { task: '예약 지시', check: '알아서 확인' };

/** 실행 상태 이름과 색 쓰임(accent: 진행, muted: 끝남, danger: 실패) */
export const RUN_STATUS: Record<RoutineRunStatus, { label: string; tone: 'accent' | 'muted' | 'danger'; summary: string }> = {
  running: { label: '실행 중', tone: 'accent', summary: '지금 실행하고 있어요.' },
  done: { label: '알림', tone: 'muted', summary: '대화에 결과를 남겼어요.' },
  silent: { label: '조용히 끝남', tone: 'muted', summary: '알릴 것이 없어 대화에 남기지 않았어요.' },
  failed: { label: '실패', tone: 'danger', summary: '실행하지 못했어요.' },
  skipped: { label: '건너뜀', tone: 'muted', summary: '이번에는 건너뛰었어요.' },
};

/** 실행 한 건의 결과 요약: 서버가 남긴 사유가 있으면 그것, 없으면 상태 설명 */
export function runSummary(r: RoutineRun): string {
  return r.note ?? RUN_STATUS[r.status].summary;
}

function dayList(days: number[]): string {
  const key = [...days].sort((a, b) => a - b).join(',');
  if (key === '1,2,3,4,5') return '평일';
  if (key === '0,6') return '주말';
  if (days.length === 7) return '매일';
  return `매주 ${WEEK.filter((d) => days.includes(d)).map((d) => DAY_LABEL[d]).join('·')}`;
}

/** "매일 09:00", "매주 월·수 09:00", "3시간마다", "12월 9일 15:00 한 번" */
export function describeSchedule(s: Schedule, now: number): string {
  if (s.kind === 'daily') return `매일 ${s.time}`;
  if (s.kind === 'weekly') return `${dayList(s.days)} ${s.time}`;
  if (s.kind === 'interval') {
    const m = s.minutes;
    if (m % 1440 === 0) return `${m / 1440}일마다`;
    return m % 60 === 0 ? `${m / 60}시간마다` : `${m}분마다`;
  }
  const d = new Date(s.at);
  const year = d.getFullYear() === new Date(now).getFullYear() ? '' : `${d.getFullYear()}년 `;
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return `${year}${d.getMonth() + 1}월 ${d.getDate()}일 ${hm} 한 번`;
}

/** 앞으로 올 때: "오늘 오후 3:05", "내일 오전 8:00", "12월 9일 오전 8:00", 해가 다르면 연도를 붙인다. */
export function formatUpcoming(ms: number, now: number): string {
  const d = new Date(ms);
  const t = new Date(now);
  const days = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days === 0) return `오늘 ${clock(d)}`;
  if (days === 1) return `내일 ${clock(d)}`;
  const year = d.getFullYear() === t.getFullYear() ? '' : `${d.getFullYear()}년 `;
  return `${year}${d.getMonth() + 1}월 ${d.getDate()}일 ${clock(d)}`;
}

/** 목록 한 줄의 다음 때: "다음 오후 3:05" 또는 꺼진 까닭 */
export function nextText(r: Routine, now: number): string {
  if (r.enabled && r.nextRunAt !== null) return `다음 ${formatUpcoming(r.nextRunAt, now)}`;
  if (r.endAt !== null && r.endAt <= now) return '종료일이 지나 꺼짐';
  if (r.schedule.kind === 'once' && r.lastRunAt !== null) return '실행을 마쳐 꺼짐';
  return '꺼짐';
}

export type RoutineListRow =
  | { kind: 'header'; key: string; title: string; count: number }
  | { kind: 'empty'; key: string; text: string }
  | { kind: 'routine'; key: string; routine: Routine };

/** 예약 목록: 봇 순서(botIds)대로 묶고, 묶음 안은 만든 순서. 목록에 없는 봇은 뒤에 붙인다. */
export function routineRows(routines: Routine[], botIds: string[], botName: (id: string) => string): RoutineListRow[] {
  if (!routines.length) return [{ kind: 'empty', key: 'empty', text: '아직 예약이 없어요. 새 예약을 만들거나 대화에서 "매일 아침 8시에 알려 줘"처럼 부탁해 보세요.' }];
  const order = [...new Set([...botIds, ...routines.map((r) => r.botId)])];
  return order.flatMap((botId) => {
    const mine = routines.filter((r) => r.botId === botId);
    if (!mine.length) return [];
    return [
      { kind: 'header' as const, key: `h-${botId}`, title: botName(botId), count: mine.length },
      ...mine.map((r) => ({ kind: 'routine' as const, key: `r-${r.id}`, routine: r })),
    ];
  });
}

/** 기록 중 아직 도는 실행이 있는가. 도는 동안 예정 시각이 와서 생긴 "건너뜀" 기록이 위에 쌓일 수 있어 맨 위만 보지 않는다. */
export function hasRunning(runs: readonly RoutineRun[]): boolean {
  return runs.some((r) => r.status === 'running');
}
