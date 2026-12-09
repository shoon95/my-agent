import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Linking, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useBotNames } from '@/features/chat/chat';
import { attemptText, isActive, jobView, safeLink, shortSha } from '@/features/dev/form';
import { useJob } from '@/features/dev/hooks';
import { StatusTag } from '@/features/dev/parts';
import { formatWhen } from '@/shared/format';
import { space, text, useTheme } from '@/shared/ui/theme';
import { useNow } from '@/shared/ui/useNow';
import { Button, ErrorText, LoadFailed, MoreText, ScreenHeader, SectionTitle } from '@/shared/ui/ui';

/** 작업(dev/jobs/x): 상태와 설명, 결과(요약·PR·실패 이유), 진행 메모와 마지막 커밋, 지시, 컴퓨터별 시도 기록, 멈추기 */
export default function JobScreen() {
  const c = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const j = useJob(Number(id));
  const botName = useBotNames();
  const now = useNow(true, 30_000);
  const [confirming, setConfirming] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const small = [text.small, { color: c.muted }];

  if (!j.data) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
        <ScreenHeader title="작업" />
        {j.failed ? (
          <View style={{ paddingHorizontal: space.lg }}>
            <LoadFailed message="작업을 불러오지 못했어요. 지운 프로젝트의 작업일 수 있어요." onRetry={j.reload} />
          </View>
        ) : (
          <ActivityIndicator color={c.accent} style={{ padding: space.xl }} />
        )}
      </SafeAreaView>
    );
  }

  const { job, attempts, workers, projects } = j.data;
  const workerName = (wid: number) => workers.find((w) => w.id === wid)?.name ?? '지운 컴퓨터';
  const v = jobView(job, workerName);
  const project = projects.find((p) => p.id === job.projectId)?.name ?? '지운 프로젝트';
  const pr = safeLink(job.prUrl);
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title={`작업 #${job.id}`} />
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.sm, paddingBottom: space.xxl }}>
        {j.failed ? <LoadFailed message="새로 불러오지 못했어요. 보이는 내용은 예전 것일 수 있어요." onRetry={j.reload} /> : null}
        <Text style={[text.heading, { color: c.ink }]}>{job.title}</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
          <StatusTag label={v.label} tone={v.tone} />
          <Text style={[...small, { flex: 1 }]}>{`${project} · ${botName(job.botId)} 봇이 맡김 · ${formatWhen(job.createdAt, now)}`}</Text>
        </View>
        {job.status === 'failed' ? <ErrorText message={`실패 이유: ${v.detail}`} /> : <Text style={[text.body, { color: c.ink }]}>{v.detail}</Text>}

        {job.summary ? (
          <>
            <SectionTitle title="결과" />
            <MoreText value={job.summary} />
          </>
        ) : null}
        {pr ? (
          <>
            <Button label="PR 열기" onPress={() => (setOpenError(null), Linking.openURL(pr).catch(() => setOpenError('PR 주소를 열지 못했어요. 주소를 길게 눌러 복사해 열어 주세요.')))} accessibilityLabel={`PR 열기, ${pr}`} />
            <Text selectable style={small}>{pr}</Text>
            <ErrorText message={openError} />
          </>
        ) : null}

        <SectionTitle title="진행" />
        <Text style={small}>{`브랜치 ${job.branch}${job.takeovers ? ` · 이어받기 ${job.takeovers}번` : ''}`}</Text>
        {job.note ? <Text style={[text.body, { color: c.ink }]}>{job.note}</Text> : <Text style={small}>아직 진행 메모가 없어요.</Text>}
        {job.sha || job.progressAt ? (
          <Text style={small}>{[job.sha && `마지막 커밋 ${shortSha(job.sha)}`, job.progressAt && `${formatWhen(job.progressAt, now)}에 알림`].filter(Boolean).join(' · ')}</Text>
        ) : null}

        <SectionTitle title="지시" />
        <MoreText value={job.instruction} />

        <SectionTitle title="컴퓨터에 보낸 기록" count={attempts.length} />
        {attempts.length ? (
          attempts.map((a, i) => (
            <Text key={a.id} style={[text.small, { color: c.ink, paddingVertical: space.xs, borderBottomWidth: 1, borderBottomColor: c.line }]}>
              {`${i + 1}. ${attemptText(a, workerName, now)}`}
            </Text>
          ))
        ) : (
          <Text style={small}>아직 어느 컴퓨터에도 보내지 않았어요.</Text>
        )}

        {isActive(job) ? (
          <View style={{ paddingTop: space.xl, gap: space.sm }}>
            {confirming ? (
              <>
                <Text style={[text.small, { color: c.ink }]}>이 작업을 멈출까요? 컴퓨터가 하던 일을 그만두고, 마지막으로 올린 커밋까지만 브랜치에 남아요. 다시 시작할 수 없어요.</Text>
                <Button label="작업 멈추기" variant="danger" onPress={() => void j.cancel().then((ok) => ok && setConfirming(false))} loading={j.busy === 'cancel'} />
                <ErrorText message={j.error?.text ?? null} />
                <Button label="그만두기" variant="outline" onPress={() => setConfirming(false)} />
              </>
            ) : (
              <Button label="작업 멈추기" variant="outline" onPress={() => setConfirming(true)} />
            )}
          </View>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}
