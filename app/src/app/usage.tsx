import { router } from 'expo-router';
import { useEffect, useRef } from 'react';
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { limitView, resetPassed, usageRows } from '@/features/usage/format';
import { type LimitStatus, useUsage } from '@/features/usage/hooks';
import { space, text, useTheme } from '@/shared/ui/theme';
import { LoadFailed, ScreenHeader, SectionTitle } from '@/shared/ui/ui';
import { useNow } from '@/shared/ui/useNow';

/** 사용량 화면: 오늘 한도, 오늘과 이번 달에 모델을 얼마나 썼는지. 관리자에게는 구성원 한도로 가는 줄이 보인다. */
export default function UsageScreen() {
  const c = useTheme();
  const { usage, admin, loading, failed, reload } = useUsage();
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
        {usage?.limit ? <TodayLimit limit={usage.limit} admin={admin} onReset={reload} /> : null}
        {periods.map((p) => (
          <View key={p.key}>
            <SectionTitle title={p.title} />
            {p.rows.map((r, i) => (
              <Row key={r.label} label={r.label} value={r.value} a11y={`${p.title} ${r.label} ${r.value}`} quiet={i > 0} big={i === 0} />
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

/**
 * 오늘 한도: 남은 금액, 쓴 만큼 찬 막대, 쓴 금액·한도·다시 열리는 시각. 다 썼으면 맨 위에 안내가 보인다.
 * 화면을 연 채 다시 열리는 시각이 지나면 사용량을 한 번 다시 읽는다(onReset).
 */
function TodayLimit({ limit, admin, onReset }: { limit: LimitStatus; admin: boolean; onReset: () => void }) {
  const c = useTheme();
  const now = useNow(true, 60_000);
  const v = limitView(limit, now);
  const reloadedFor = useRef<number | null>(null);
  const passed = resetPassed(limit, now);
  useEffect(() => {
    if (!passed || reloadedFor.current === limit.resetsAt) return;
    reloadedFor.current = limit.resetsAt;
    onReset();
  }, [passed, limit.resetsAt, onReset]);
  const tone = limit.exceeded ? c.danger : c.accent;
  return (
    <View>
      <SectionTitle title="오늘 한도" />
      {v.notice ? (
        <Text accessibilityRole="alert" style={[text.body, { color: c.danger, paddingBottom: space.sm }]}>
          {v.notice}
        </Text>
      ) : null}
      <Text style={[text.title, { color: limit.exceeded ? c.danger : c.ink, fontVariant: ['tabular-nums'], paddingBottom: v.ratio === null ? space.sm : 0 }]}>
        {v.headline}
      </Text>
      {v.ratio !== null ? (
        <View
          accessibilityRole="progressbar"
          accessibilityLabel="오늘 쓴 비율"
          accessibilityValue={{ min: 0, max: 100, now: Math.round(v.ratio * 100) }}
          style={{ height: space.sm, borderRadius: space.xs, backgroundColor: c.line, overflow: 'hidden', marginTop: space.md, marginBottom: space.sm }}
        >
          <View style={{ width: `${v.ratio * 100}%`, height: '100%', backgroundColor: tone }} />
        </View>
      ) : null}
      {v.rows.map((r) => (
        <Row key={r.label} label={r.label} note={r.note} value={r.value} a11y={`${r.label} ${r.value}${r.note ? `, ${r.note}` : ''}`} />
      ))}
      {admin ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="구성원 한도 보기와 바꾸기"
          onPress={() => router.push('/limits')}
          style={({ pressed }) => ({
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: space.md,
            minHeight: 44,
            paddingVertical: space.sm,
            borderBottomWidth: 1,
            borderBottomColor: c.line,
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <View style={{ flex: 1 }}>
            <Text style={[text.body, { color: c.ink }]}>구성원 한도</Text>
            <Text style={[text.small, { color: c.muted }]}>관리자만 보여요. 구성원마다 하루 한도를 바꿔요.</Text>
          </View>
          <Text style={[text.small, { color: c.accent, fontWeight: '600' }]}>열기</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** 이름과 값 한 줄. quiet면 이름이 작고 흐리다(세부 항목), big이면 값이 크다(기간의 요금). note는 이름 아래 작은 글. */
function Row(props: { label: string; value: string; note?: string; a11y: string; quiet?: boolean; big?: boolean }) {
  const { label, value, note, a11y, quiet, big } = props;
  const c = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={a11y}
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
      <View style={{ flexShrink: 1 }}>
        <Text style={[quiet ? text.small : text.body, { color: quiet ? c.muted : c.ink }]}>{label}</Text>
        {note ? <Text style={[text.small, { color: c.muted }]}>{note}</Text> : null}
      </View>
      <Text style={[big ? text.heading : text.body, { color: c.ink, fontVariant: ['tabular-nums'] }]}>{value}</Text>
    </View>
  );
}
