import type { Approval } from '../approvals/service.ts';
import type { Message } from '../messages/store.ts';
import type { Run } from '../runs/store.ts';
import type { Task } from '../tasks/store.ts';

/** 대화 실행 중 바깥(앱 연결, 이벤트 채널, 푸시, 루틴)으로 알리는 일 */
export type ChatEvent =
  | { type: 'user'; message: Message }
  | { type: 'text'; text: string }
  | { type: 'tool'; name: string }
  | { type: 'task'; task: Task }
  | { type: 'done'; message: Message }
  | { type: 'error'; message: string }
  | { type: 'run'; run: Run }
  | { type: 'approval'; approval: Approval };
