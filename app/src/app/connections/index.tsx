import { router } from 'expo-router';
import { useCallback } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { botsUsing } from '@/features/connections/form';
import { type Connection, useConnectionList } from '@/features/connections/hooks';
import { ConnectionRow, ConnectionsEmpty } from '@/features/connections/parts';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Button, LoadFailed, ScreenHeader } from '@/shared/ui/ui';

/** 연결 목록: 바깥 서비스(MCP 서버)마다 이름, 호스트, 켜짐, 도구·봇 수, 받은 때. 누르면 연결 화면, 아래에서 새 연결을 더한다. */
export default function Connections() {
  const c = useTheme();
  const { connections, bots, loading, failed, reload } = useConnectionList();
  const open = useCallback((id: number) => router.push({ pathname: '/connections/[id]', params: { id: String(id) } }), []);
  const add = useCallback(() => router.push('/connections/new'), []);
  const now = Date.now();

  const renderItem = useCallback(
    ({ item }: { item: Connection }) => <ConnectionRow connection={item} bots={botsUsing(bots ?? [], item.id)} now={now} onOpen={open} />,
    [bots, now, open],
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title="연결" />
      <FlatList
        data={connections ?? []}
        keyExtractor={(k) => String(k.id)}
        renderItem={renderItem}
        contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: space.xxl }}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={reload} tintColor={c.accent} colors={[c.accent]} />}
        ListHeaderComponent={
          <View style={{ gap: space.md, paddingTop: space.lg, paddingBottom: space.sm }}>
            {failed ? (
              <LoadFailed message={connections ? '새로 불러오지 못했어요. 보이는 목록은 예전 것일 수 있어요.' : '연결을 불러오지 못했어요.'} onRetry={reload} />
            ) : null}
            {connections?.length ? (
              <Text style={[text.small, { color: c.muted }]}>봇이 쓸 수 있는 바깥 서비스예요. 어느 봇이 쓸지는 연결이나 봇 설정에서 골라요.</Text>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="저장된 로그인 보기"
              onPress={() => router.push('/logins')}
              style={({ pressed }) => ({ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: c.line, opacity: pressed ? 0.7 : 1 })}
            >
              <View style={{ flex: 1, gap: space.xs }}>
                <Text style={[text.body, { color: c.ink, fontWeight: '600' }]}>저장된 로그인</Text>
                <Text style={[text.small, { color: c.muted }]}>봇 브라우저가 기억하는 사이트 로그인과 사용 기록</Text>
              </View>
              <Text style={[text.small, { color: c.accent, fontWeight: '600' }]}>보기</Text>
            </Pressable>
          </View>
        }
        ListEmptyComponent={connections ? <ConnectionsEmpty onAdd={add} /> : failed ? undefined : <ActivityIndicator color={c.accent} style={{ padding: space.xl }} />}
        ListFooterComponent={
          connections?.length ? (
            <View style={{ paddingTop: space.lg }}>
              <Button label="연결 추가" variant="outline" onPress={add} />
            </View>
          ) : undefined
        }
      />
    </SafeAreaView>
  );
}
