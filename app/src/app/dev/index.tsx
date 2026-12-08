import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { isActive } from '@/features/dev/form';
import { type Job, useDevData } from '@/features/dev/hooks';
import { JobRow, ProjectRow, WorkerRow } from '@/features/dev/parts';
import { space, text, useTheme } from '@/shared/ui/theme';
import { useNow } from '@/shared/ui/useNow';
import { Button, LoadFailed, ScreenHeader, SectionTitle } from '@/shared/ui/ui';

/**
 * 개발(dev): 개발 봇이 맡긴 작업, 작업을 할 내 컴퓨터, 작업할 저장소(프로젝트)를 한 화면에.
 * 작업 상태와 컴퓨터 켜짐·꺼짐은 이벤트 채널로 바로 바뀐다. 줄을 누르면 각 화면으로 간다.
 */
export default function Dev() {
  const c = useTheme();
  const { data, loading, failed, reload } = useDevData();
  const [pulled, setPulled] = useState(false);
  // 당겨서 새로 읽기가 끝나면 끈다(그 뒤 화면 복귀·reset으로 다시 읽을 때는 위 로딩 표시를 띄우지 않는다).
  useEffect(() => {
    if (!loading) setPulled(false);
  }, [loading]);
  const now = useNow(true, 30_000);
  const openJob = useCallback((id: number) => router.push({ pathname: '/dev/jobs/[id]', params: { id: String(id) } }), []);
  const openWorker = useCallback((id: number) => router.push({ pathname: '/dev/workers/[id]', params: { id: String(id) } }), []);
  const openProject = useCallback((id: number) => router.push({ pathname: '/dev/projects/edit', params: { id: String(id) } }), []);
  const workerName = useCallback((id: number) => data?.workers.find((w) => w.id === id)?.name ?? '지운 컴퓨터', [data]);
  const projectName = (id: number) => data?.projects.find((p) => p.id === id)?.name ?? '지운 프로젝트';
  const small = [text.small, { color: c.muted }];

  const jobs = (list: Job[]) =>
    list.map((j) => <JobRow key={j.id} job={j} project={projectName(j.projectId)} workerName={workerName} now={now} onOpen={openJob} />);

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title="개발" />
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: space.xxl }}
        refreshControl={<RefreshControl refreshing={pulled && loading} onRefresh={() => (setPulled(true), reload())} tintColor={c.accent} colors={[c.accent]} />}
      >
        {failed ? <LoadFailed message={data ? '새로 불러오지 못했어요. 보이는 내용은 예전 것일 수 있어요.' : '불러오지 못했어요.'} onRetry={reload} /> : null}
        {!data ? (
          failed ? null : <ActivityIndicator color={c.accent} style={{ padding: space.xl }} />
        ) : (
          <>
            <Text style={[...small, { paddingTop: space.lg }]}>개발 봇에게 대화로 코드 일을 부탁하면, 승인한 뒤 프로젝트에 붙은 내 컴퓨터가 작업 브랜치에서 하고 결과를 대화에 남겨요.</Text>

            <SectionTitle title="진행 중인 작업" count={data.jobs.filter(isActive).length} />
            {data.jobs.some(isActive) ? jobs(data.jobs.filter(isActive)) : <Text style={small}>지금 하는 작업이 없어요.</Text>}

            <SectionTitle title="컴퓨터" count={data.workers.length} />
            {data.workers.length ? (
              data.workers.map((w) => <WorkerRow key={w.id} worker={w} now={now} onOpen={openWorker} />)
            ) : (
              <Text style={small}>작업자 프로그램을 켤 컴퓨터(맥북, 집 서버 등)를 등록해요.</Text>
            )}
            <View style={{ paddingTop: space.md }}>
              <Button label="컴퓨터 등록" variant="outline" onPress={() => router.push('/dev/workers/new')} />
            </View>

            <SectionTitle title="프로젝트" count={data.projects.length} />
            {data.projects.length ? (
              data.projects.map((p) => <ProjectRow key={p.id} project={p} workers={data.workers} onOpen={openProject} />)
            ) : (
              <Text style={small}>작업할 git 저장소와 그 저장소를 맡을 컴퓨터를 정해요.</Text>
            )}
            <View style={{ paddingTop: space.md }}>
              <Button label="프로젝트 추가" variant="outline" onPress={() => router.push('/dev/projects/edit')} />
            </View>

            {data.jobs.some((j) => !isActive(j)) ? (
              <>
                <SectionTitle title="지난 작업" />
                {jobs(data.jobs.filter((j) => !isActive(j)))}
              </>
            ) : null}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
