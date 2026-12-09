import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { RefreshControl, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useBotNames } from '@/features/chat/chat';
import { describeSchedule, formatUpcoming, nextText, RUN_STATUS, runSummary } from '@/features/routines/format';
import { useRoutine } from '@/features/routines/hooks';
import { KindTag, Toggle } from '@/features/routines/parts';
import { formatWhen } from '@/shared/format';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText, goBack, LoadFailed, MoreText, ScreenHeader, SectionTitle } from '@/shared/ui/ui';
import { useNow } from '@/shared/ui/useNow';

/** 예약 자세히: 일정과 지시, 켜기·끄기, 지금 한 번 실행, 고치기·지우기, 최근 실행 기록 20건 */
export default function RoutineDetail() {
  const c = useTheme();
  const id = Number(useLocalSearchParams<{ id: string }>().id);
  const r = useRoutine(id);
  const botName = useBotNames();
  const now = useNow(true, 30_000);
  const [confirming, setConfirming] = useState(false);
  const routine = r.routine;

  // 확인 단계를 열고 닫을 때 지난 지우기 실패 문구를 지운다.
  function open() {
    r.clearRemoveError();
    setConfirming(true);
  }
  function close() {
    r.clearRemoveError();
    setConfirming(false);
  }

  async function remove() {
    if (await r.remove()) goBack('/routines');
  }

  const facts = routine
    ? [
        `${botName(routine.botId)} · ${describeSchedule(routine.schedule, now)}`,
        nextText(routine, now),
        routine.lastRunAt !== null ? `마지막 실행 ${formatWhen(routine.lastRunAt, now)}` : '아직 실행한 적 없음',
        routine.quiet ? '변화 없으면 알리지 않음' : '돌 때마다 대화에 남김',
        routine.endAt !== null ? `${formatUpcoming(routine.endAt, now)}까지` : null,
      ].filter((s): s is string => !!s)
    : [];

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title={routine?.name ?? '예약'} />
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: space.xxl, gap: space.md }}
        refreshControl={<RefreshControl refreshing={r.loading} onRefresh={r.reload} tintColor={c.accent} colors={[c.accent]} />}
      >
        {r.failed ? <LoadFailed message="예약을 불러오지 못했어요." onRetry={r.reload} /> : null}
        {!r.loading && !r.failed && !routine ? (
          <Text style={[text.body, { color: c.muted, paddingTop: space.xl }]}>없는 예약이에요. 이미 지워졌을 수 있어요.</Text>
        ) : null}
        {routine ? (
          <>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, paddingTop: space.lg }}>
              <View style={{ flex: 1, alignItems: 'flex-start', gap: space.xs }}>
                <KindTag kind={routine.kind} />
                <Text style={[text.small, { color: c.muted }]}>{facts.join('\n')}</Text>
              </View>
              <Toggle label="이 예약 켜기" value={routine.enabled} disabled={r.toggling} onChange={r.toggle} />
            </View>
            <ErrorText message={r.toggleError} />
            {routine.kind === 'check' ? (
              <Text style={[text.small, { color: c.muted }]}>
                때가 되면 기억과 할 일, 최근 대화를 보고 먼저 알릴 일이 있을 때만 말해요. 방금 대화했다면 끼어들지 않아요.
              </Text>
            ) : null}
            <View style={{ paddingVertical: space.sm }}>
              <MoreText value={routine.instruction} />
            </View>
            <Button label="지금 한 번 실행" onPress={r.runNow} loading={r.acting === 'run'} />
            {r.notice ? (
              <Text accessibilityRole="alert" style={[text.small, { color: r.notice.error ? c.danger : c.muted }]}>
                {r.notice.text}
              </Text>
            ) : null}
            <Button label="고치기" variant="outline" onPress={() => router.push({ pathname: '/routines/edit', params: { id: String(routine.id) } })} />
            <SectionTitle title="실행 기록" count={r.runs?.length} />
            {r.runs?.length === 0 ? <Text style={[text.small, { color: c.muted }]}>아직 실행한 적이 없어요.</Text> : null}
            {r.runs?.map((run) => {
              const s = RUN_STATUS[run.status];
              return (
                <View key={run.id} style={{ gap: space.xs, paddingBottom: space.md, borderBottomWidth: 1, borderBottomColor: c.line }}>
                  <Text style={[text.small, { color: c.muted }]}>
                    <Text style={{ color: s.tone === 'muted' ? c.ink : c[s.tone], fontWeight: '600' }}>{s.label}</Text>
                    {`  ${formatWhen(run.createdAt, now)}`}
                  </Text>
                  <MoreText value={runSummary(run)} color={run.status === 'failed' ? c.danger : c.muted} />
                </View>
              );
            })}
            <View style={{ paddingTop: space.xl, gap: space.sm }}>
              {confirming ? (
                <>
                  <Text style={[text.small, { color: c.ink }]}>이 예약을 지울까요? 실행 기록도 함께 사라지고 되돌릴 수 없어요.</Text>
                  <Button label="지우기" variant="danger" onPress={remove} loading={r.acting === 'remove'} />
                  <ErrorText message={r.removeError} />
                  <Button label="그만두기" variant="outline" onPress={() => close()} />
                </>
              ) : (
                <Button label="예약 지우기" variant="outline" onPress={() => open()} />
              )}
            </View>
          </>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}
