import { useCallback, useMemo } from 'react';
import { FlatList, RefreshControl, Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useBotNames } from '@/features/chat/chat';
import { type TaskListRow, taskRows } from '@/features/tasks/group';
import { useTaskList } from '@/features/tasks/hooks';
import { TaskRow } from '@/features/tasks/TaskRow';
import { space, text, useTheme } from '@/shared/ui/theme';
import { LoadFailed, ScreenHeader, SectionTitle } from '@/shared/ui/ui';
import { useNow } from '@/shared/ui/useNow';

/** 할 일 화면: 봇에게 맡긴 일을 진행 중과 끝남으로 나눠 보인다. 이벤트로 바뀐 상태도 바로 반영된다. */
export default function Tasks() {
  const c = useTheme();
  const { groups, loading, failed, reload } = useTaskList();
  const botName = useBotNames();
  const now = useNow(true, 60_000);

  const rows = useMemo(() => (groups ? taskRows(groups) : []), [groups]);

  const renderItem = useCallback(
    ({ item }: { item: TaskListRow }) => {
      if (item.kind === 'header') return <SectionTitle title={item.title} count={item.count} />;
      if (item.kind === 'empty') return <Text style={[text.small, { color: c.muted }]}>{item.text}</Text>;
      return <TaskRow task={item.task} botName={botName(item.task.botId)} now={now} />;
    },
    [c, botName, now],
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title="할 일" />
      <FlatList
        data={rows}
        keyExtractor={(r) => r.key}
        renderItem={renderItem}
        contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: space.xxl }}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={reload} tintColor={c.accent} colors={[c.accent]} />}
        ListHeaderComponent={
          failed ? (
            <LoadFailed message={groups ? '새로 불러오지 못했어요. 보이는 목록은 예전 것일 수 있어요.' : '할 일을 불러오지 못했어요.'} onRetry={reload} />
          ) : undefined
        }
      />
    </SafeAreaView>
  );
}
