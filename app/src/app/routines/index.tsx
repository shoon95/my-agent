import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo } from 'react';
import { FlatList, Pressable, RefreshControl, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useBotNames, useChat } from '@/features/chat/chat';
import { type RoutineListRow, routineRows } from '@/features/routines/format';
import { useRoutineList } from '@/features/routines/hooks';
import { RoutineRow } from '@/features/routines/parts';
import { describeDailyMax, describeQuiet } from '@/features/settings/form';
import { useSettings } from '@/features/settings/hooks';
import { radius, space, text, useTheme } from '@/shared/ui/theme';
import { Button, LoadFailed, ScreenHeader, SectionTitle } from '@/shared/ui/ui';
import { useNow } from '@/shared/ui/useNow';

/** 예약 화면: 봇별로 묶은 예약과 켜기·끄기. routines?botId=x로 열면 그 봇 것만 보인다. 위쪽에서 먼저 말 걸기 설정으로 간다. */
export default function Routines() {
  const c = useTheme();
  const { botId } = useLocalSearchParams<{ botId?: string }>();
  const { routines, loading, failed, reload, toggle, pending, errors } = useRoutineList(botId);
  const { settings, reload: reloadSettings } = useSettings();
  const { bots } = useChat();
  const botName = useBotNames();
  const now = useNow(true, 60_000);

  const rows = useMemo(() => (routines ? routineRows(routines, bots?.map((b) => b.id) ?? [], botName) : []), [routines, bots, botName]);
  // 당겨서 새로고침·다시 불러오기는 예약과 위쪽 설정 요약을 함께 다시 읽는다.
  const refresh = useCallback(() => {
    reload();
    reloadSettings();
  }, [reload, reloadSettings]);
  const open = useCallback((id: number) => router.push({ pathname: '/routines/[id]', params: { id: String(id) } }), []);

  const renderItem = useCallback(
    ({ item }: { item: RoutineListRow }) => {
      if (item.kind === 'header') return <SectionTitle title={item.title} count={item.count} />;
      if (item.kind === 'empty') return <Text style={[text.small, { color: c.muted, paddingTop: space.lg }]}>{item.text}</Text>;
      const id = item.routine.id;
      return <RoutineRow routine={item.routine} now={now} busy={id in pending} error={errors[id]} onOpen={open} onToggle={toggle} />;
    },
    [c, now, pending, errors, open, toggle],
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title={botId ? `${botName(botId)} 예약` : '예약'} />
      <FlatList
        data={rows}
        keyExtractor={(r) => r.key}
        renderItem={renderItem}
        contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: space.xxl }}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={refresh} tintColor={c.accent} colors={[c.accent]} />}
        ListHeaderComponent={
          <View style={{ gap: space.md, paddingTop: space.lg }}>
            {failed ? (
              <LoadFailed message={routines ? '새로 불러오지 못했어요. 보이는 목록은 예전 것일 수 있어요.' : '예약을 불러오지 못했어요.'} onRetry={refresh} />
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="먼저 말 걸기 설정 바꾸기"
              onPress={() => router.push('/settings')}
              style={({ pressed }) => ({ gap: space.xs, padding: space.md, borderRadius: radius.card, borderWidth: 1, borderColor: c.line, backgroundColor: c.surface, opacity: pressed ? 0.7 : 1 })}
            >
              <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <Text style={[text.small, { color: c.ink, fontWeight: '600' }]}>먼저 말 걸기</Text>
                <Text style={[text.small, { color: c.accent, fontWeight: '600' }]}>바꾸기</Text>
              </View>
              <Text style={[text.small, { color: c.muted }]}>
                {settings
                  ? `조용한 시간 ${describeQuiet(settings)} · ${describeDailyMax(settings.dailyProactiveMax)}`
                  : '조용한 시간과 하루 횟수를 정해요.'}
              </Text>
            </Pressable>
            <Button label="새 예약 만들기" variant="outline" onPress={() => router.push({ pathname: '/routines/edit', params: botId ? { botId } : {} })} />
          </View>
        }
      />
    </SafeAreaView>
  );
}
