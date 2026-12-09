import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo } from 'react';
import { ActivityIndicator, FlatList, RefreshControl, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useBotNames } from '@/features/chat/chat';
import { Toggle } from '@/features/routines/parts';
import { onFirst } from '@/features/skills/form';
import { type SkillSummary, useSkillList } from '@/features/skills/hooks';
import { SkillRow, SkillsEmpty } from '@/features/skills/parts';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Button, LoadFailed, ScreenHeader } from '@/shared/ui/ui';

/**
 * 봇 하나의 스킬(bots/x/skills): 모든 스킬을 이 봇에게 켠 것부터 보이고, 스위치로 켜고 끈다.
 * 순서는 읽어 온 때 기준이라 스위치를 눌러도 줄이 움직이지 않는다. 이름을 누르면 스킬 화면으로 간다.
 */
export default function BotSkills() {
  const c = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const botName = useBotNames();
  const { skills, loaded, loading, failed, reload, toggle, pending, errors } = useSkillList();
  // 줄 순서는 서버에서 새로 읽었을 때만 정한다(누른 값으로 줄이 옮겨 다니지 않게).
  const order = useMemo(() => (loaded ? onFirst(loaded, id).map((s) => s.id) : []), [loaded, id]);
  const rows = useMemo(() => {
    const byId = new Map((skills ?? []).map((s) => [s.id, s]));
    return order.flatMap((x) => byId.get(x) ?? []);
  }, [skills, order]);
  const onCount = skills?.filter((s) => s.botIds.includes(id)).length ?? 0;

  const open = useCallback((skillId: number) => router.push({ pathname: '/skills/[id]', params: { id: String(skillId) } }), []);
  const create = useCallback(() => router.push({ pathname: '/skills/[id]', params: { id: 'new', botId: id } }), [id]);

  const renderItem = useCallback(
    ({ item }: { item: SkillSummary }) => {
      const on = item.botIds.includes(id);
      return (
        <SkillRow
          skill={item}
          a11yExtra={on ? '켜짐' : '꺼짐'}
          onOpen={open}
          error={errors[item.id]}
          right={<Toggle label={`${item.name} 켜기`} value={on} disabled={item.id in pending} onChange={(v) => toggle(item, id, v)} />}
        />
      );
    },
    [id, open, errors, pending, toggle],
  );

  const name = botName(id);
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title={`${name} 스킬`} />
      <FlatList
        data={rows}
        keyExtractor={(s) => String(s.id)}
        renderItem={renderItem}
        contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: space.xxl }}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={reload} tintColor={c.accent} colors={[c.accent]} />}
        ListHeaderComponent={
          <View style={{ gap: space.md, paddingTop: space.lg, paddingBottom: space.sm }}>
            {failed ? (
              <LoadFailed message={skills ? '새로 불러오지 못했어요. 보이는 목록은 예전 것일 수 있어요.' : '스킬을 불러오지 못했어요.'} onRetry={reload} />
            ) : null}
            {skills?.length ? (
              <View style={{ gap: space.xs }}>
                <Text style={[text.heading, { color: c.ink }]}>{onCount ? `켠 스킬 ${onCount}개` : '켠 스킬 없음'}</Text>
                <Text style={[text.small, { color: c.muted }]}>이 봇은 일이 켠 스킬의 설명과 맞으면 그 방법대로 해요. 스위치로 켜고 꺼요.</Text>
              </View>
            ) : null}
          </View>
        }
        ListEmptyComponent={skills ? <SkillsEmpty onCreate={create} /> : failed ? undefined : <ActivityIndicator color={c.accent} style={{ padding: space.xl }} />}
        ListFooterComponent={
          skills?.length ? (
            <View style={{ gap: space.sm, paddingTop: space.lg }}>
              <Button label="새 스킬 만들기" variant="outline" onPress={create} />
              <Button label="전체 스킬 보기" variant="outline" onPress={() => router.push('/skills')} />
            </View>
          ) : undefined
        }
      />
    </SafeAreaView>
  );
}
