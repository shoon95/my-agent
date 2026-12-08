import { RefreshControl, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { usageRows } from '@/features/usage/format';
import { useUsage } from '@/features/usage/hooks';
import { space, text, useTheme } from '@/shared/ui/theme';
import { LoadFailed, ScreenHeader, SectionTitle } from '@/shared/ui/ui';

/** 사용량 화면: 오늘과 이번 달에 모델을 얼마나 썼는지 */
export default function UsageScreen() {
  const c = useTheme();
  const { usage, loading, failed, reload } = useUsage();
  const periods = usage
    ? [
        { key: 'today', title: '오늘', rows: usageRows(usage.today) },
        { key: 'month', title: '이번 달', rows: usageRows(usage.month) },
      ]
    : [];

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title="사용량" />
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: space.xxl }}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={reload} tintColor={c.accent} colors={[c.accent]} />}
      >
        {failed ? (
          <LoadFailed message={usage ? '새로 불러오지 못했어요. 보이는 값은 예전 것일 수 있어요.' : '사용량을 불러오지 못했어요.'} onRetry={reload} />
        ) : null}
        {periods.map((p) => (
          <View key={p.key}>
            <SectionTitle title={p.title} />
            {p.rows.map((r, i) => (
              <View
                key={r.label}
                accessible
                accessibilityLabel={`${p.title} ${r.label} ${r.value}`}
                style={{
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: space.md,
                  minHeight: 44,
                  paddingVertical: space.sm,
                  borderBottomWidth: 1,
                  borderBottomColor: c.line,
                }}
              >
                <Text style={[i === 0 ? text.body : text.small, { color: i === 0 ? c.ink : c.muted }]}>{r.label}</Text>
                <Text style={[i === 0 ? text.heading : text.body, { color: c.ink, fontVariant: ['tabular-nums'] }]}>{r.value}</Text>
              </View>
            ))}
          </View>
        ))}
        {usage ? (
          <Text style={[text.small, { color: c.muted, paddingTop: space.lg }]}>
            요금은 같은 양을 API로 썼다면 냈을 금액으로 환산한 값이에요. 구독으로 쓰는 동안에는 실제 청구 금액과 달라요. 오늘과 이번
            달은 서버 시간대 기준이에요.
          </Text>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}
