import { router } from 'expo-router';
import { memo, useCallback } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useBotNames } from '@/features/chat/chat';
import { Tag } from '@/features/connections/parts';
import { type SavedLogin, useSavedLogins } from '@/features/logins/hooks';
import { lastUsedText, SAVE_LABEL, savedState } from '@/features/logins/saved';
import { space, text, useTheme } from '@/shared/ui/theme';
import { LoadFailed, ScreenHeader } from '@/shared/ui/ui';
import { useReloadOnFocus } from '@/shared/useLoad';

/** 저장된 로그인: 봇 브라우저가 기억하는 사이트마다 사이트, 봇, 저장 방식, 마지막 사용, 실패·멈춤. 누르면 상세(사용 기록·지우기). */
export default function SavedLogins() {
  const c = useTheme();
  const botName = useBotNames();
  const { data: logins, loading, failed, reload } = useSavedLogins();
  useReloadOnFocus(reload);
  const now = Date.now();

  const renderItem = useCallback(
    ({ item }: { item: SavedLogin }) => <SavedRow login={item} botName={botName(item.botId)} now={now} />,
    [botName, now],
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title="저장된 로그인" />
      <FlatList
        data={logins ?? []}
        keyExtractor={(l) => String(l.id)}
        renderItem={renderItem}
        contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: space.xxl }}
        refreshControl={<RefreshControl refreshing={loading && !!logins} onRefresh={reload} tintColor={c.accent} colors={[c.accent]} />}
        ListHeaderComponent={
          <View style={{ gap: space.md, paddingTop: space.lg, paddingBottom: space.sm }}>
            {failed ? <LoadFailed message={logins ? '새로 불러오지 못했어요. 보이는 목록은 예전 것일 수 있어요.' : '저장된 로그인을 불러오지 못했어요.'} onRetry={reload} /> : null}
            {logins?.length ? (
              <Text style={[text.small, { color: c.muted }]}>봇 브라우저가 로그인 상태를 기억하는 사이트예요. 지우면 그 사이트에서 로그아웃돼요.</Text>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          logins ? (
            <View style={{ gap: space.sm, paddingTop: space.xl }}>
              <Text style={[text.heading, { color: c.ink }]}>저장된 로그인이 없어요</Text>
              <Text style={[text.body, { color: c.muted }]}>봇이 사이트 로그인을 물을 때 기억하기를 고르면 여기에 보여요.</Text>
            </View>
          ) : failed ? undefined : (
            <ActivityIndicator color={c.accent} style={{ padding: space.xl }} />
          )
        }
      />
    </SafeAreaView>
  );
}

const SavedRow = memo(function SavedRow({ login: l, botName, now }: { login: SavedLogin; botName: string; now: number }) {
  const c = useTheme();
  const state = savedState(l);
  const meta = [botName, SAVE_LABEL[l.save], lastUsedText(l, now)].join(' · ');
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[l.site, meta, state?.text].filter(Boolean).join(', ')}
      onPress={() => router.push({ pathname: '/logins/[id]', params: { id: String(l.id) } })}
      style={({ pressed }) => ({ paddingVertical: space.md, gap: space.xs, borderBottomWidth: 1, borderBottomColor: c.line, opacity: pressed ? 0.7 : 1 })}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
        <Text style={[text.body, { color: c.ink, fontWeight: '600', flex: 1 }]} numberOfLines={1}>
          {l.site}
        </Text>
        {state ? <Tag label={state.text} strong={state.strong} /> : null}
      </View>
      <Text style={[text.small, { color: c.muted }]} numberOfLines={1}>
        {meta}
      </Text>
    </Pressable>
  );
});
