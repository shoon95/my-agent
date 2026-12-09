import { router } from 'expo-router';
import { useCallback } from 'react';
import { ActivityIndicator, FlatList, RefreshControl, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { botCountText } from '@/features/skills/form';
import { type SkillSummary, useSkillList } from '@/features/skills/hooks';
import { SkillRow, SkillsEmpty } from '@/features/skills/parts';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Button, LoadFailed, ScreenHeader } from '@/shared/ui/ui';

/** 스킬 목록: 저장된 방법마다 이름, 언제 쓰는지, 켠 봇 수. 누르면 보기·고치기로, 아래에서 새 스킬을 만든다. */
export default function Skills() {
  const c = useTheme();
  const { skills, loading, failed, reload } = useSkillList();
  const open = useCallback((id: number) => router.push({ pathname: '/skills/[id]', params: { id: String(id) } }), []);
  const create = useCallback(() => router.push({ pathname: '/skills/[id]', params: { id: 'new' } }), []);

  const renderItem = useCallback(
    ({ item }: { item: SkillSummary }) => {
      const bots = botCountText(item.botIds.length);
      return (
        <SkillRow
          skill={item}
          a11yExtra={bots}
          onOpen={open}
          right={<Text style={[text.small, { color: item.botIds.length ? c.ink : c.muted }]}>{bots}</Text>}
        />
      );
    },
    [c, open],
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title="스킬" />
      <FlatList
        data={skills ?? []}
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
              <Text style={[text.small, { color: c.muted }]}>봇이 되풀이하는 일을 어떻게 할지 적어 둔 방법이에요. 켠 봇만 써요.</Text>
            ) : null}
          </View>
        }
        ListEmptyComponent={skills ? <SkillsEmpty onCreate={create} /> : failed ? undefined : <ActivityIndicator color={c.accent} style={{ padding: space.xl }} />}
        ListFooterComponent={
          skills?.length ? (
            <View style={{ paddingTop: space.lg }}>
              <Button label="새 스킬 만들기" variant="outline" onPress={create} />
            </View>
          ) : undefined
        }
      />
    </SafeAreaView>
  );
}
