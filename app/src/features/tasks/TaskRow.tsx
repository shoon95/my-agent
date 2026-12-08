import { memo } from 'react';
import { Text, View } from 'react-native';
import type { Task } from '@/features/chat/api';
import { formatWhen } from '@/shared/format';
import { space, text, useTheme } from '@/shared/ui/theme';
import { MoreText } from '@/shared/ui/ui';
import { TASK_STATUS_LABEL } from './group';

/** 할 일 한 줄: 제목, 상태, 맡은 봇과 시각, 결과(길면 접힘) */
export const TaskRow = memo(function TaskRow({ task, botName, now }: { task: Task; botName: string; now: number }) {
  const c = useTheme();
  const finished = task.status === 'done' || task.status === 'failed';
  const statusColor = task.status === 'failed' ? c.danger : finished ? c.muted : c.accent;
  const when = finished ? `${formatWhen(task.updatedAt, now)}에 끝남` : `${formatWhen(task.createdAt, now)}에 맡김`;
  return (
    <View
      accessibilityLabel={`${task.title}, ${botName}, ${TASK_STATUS_LABEL[task.status]}`}
      style={{ paddingVertical: space.md, gap: space.xs, borderBottomWidth: 1, borderBottomColor: c.line }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: space.sm }}>
        <Text style={[text.body, { color: c.ink, flex: 1 }]}>{task.title}</Text>
        <Text style={[text.small, { color: statusColor, fontWeight: '600' }]}>{TASK_STATUS_LABEL[task.status]}</Text>
      </View>
      <Text style={[text.small, { color: c.muted }]}>
        {botName} · {when}
      </Text>
      {task.result ? (
        <View style={{ paddingTop: space.xs }}>
          <MoreText value={task.result} color={task.status === 'failed' ? c.danger : c.ink} />
        </View>
      ) : null}
    </View>
  );
});
