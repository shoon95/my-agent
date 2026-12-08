import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { knownWorkers, LIMITS, type ProjectDraft, type ProjectErrors, type ProjectField, projectDraft, REPO_HINT, toggleWorker, validateProject } from '@/features/dev/form';
import { useProjectEdit } from '@/features/dev/hooks';
import { PLAIN } from '@/features/connections/parts';
import { Toggle } from '@/features/routines/parts';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText, goBack, LoadFailed, ScreenHeader, SectionTitle, TextField } from '@/shared/ui/ui';

/** 프로젝트 추가·편집(dev/projects/edit, 편집은 ?id=): 이름, 저장소 주소, 저장소 규칙, 맡을 컴퓨터. 편집이면 지우기도 있다. */
export default function ProjectEdit() {
  const c = useTheme();
  const params = useLocalSearchParams<{ id?: string }>();
  const id = params.id ? Number(params.id) : null;
  const p = useProjectEdit(id);
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title={id === null ? '프로젝트 추가' : (p.project?.name ?? '프로젝트')} />
      {p.data && (id === null || p.project) ? (
        <Form p={p} />
      ) : p.failed ? (
        <View style={{ paddingHorizontal: space.lg }}>
          <LoadFailed message="불러오지 못했어요." onRetry={p.reload} />
        </View>
      ) : p.missing ? (
        <Text style={[text.body, { color: c.muted, padding: space.lg }]}>없는 프로젝트예요. 이미 지웠을 수 있어요.</Text>
      ) : (
        <ActivityIndicator color={c.accent} style={{ padding: space.xl }} />
      )}
    </SafeAreaView>
  );
}

function Form({ p }: { p: ReturnType<typeof useProjectEdit> }) {
  const c = useTheme();
  const workers = p.data?.workers ?? [];
  const [d, setD] = useState<ProjectDraft>(() => projectDraft(p.project ?? undefined));
  const [errors, setErrors] = useState<ProjectErrors>({});
  const [confirming, setConfirming] = useState(false);
  const picked = knownWorkers(d.workerIds, workers);
  const small = [text.small, { color: c.muted }];

  const set = (field: ProjectField, patch: Partial<ProjectDraft>) => {
    setD((x) => ({ ...x, ...patch }));
    setErrors(({ [field]: _, ...rest }) => rest);
    p.clearError();
  };
  const fieldError = (f: ProjectField) => errors[f] ?? (p.error?.at === 'save' && p.error.field === f ? p.error.text : null);

  async function save() {
    const v = validateProject({ ...d, workerIds: picked });
    setErrors(v.ok ? {} : v.errors);
    if (v.ok && (await p.save(v.input))) goBack('/dev');
  }

  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.lg, paddingBottom: space.xxl }} keyboardShouldPersistTaps="handled">
        <TextField label={`이름 (${LIMITS.name}자까지)`} value={d.name} onChangeText={(name) => set('name', { name })} placeholder="예: 가계부 앱" error={fieldError('name')} />
        <View style={{ gap: space.xs }}>
          <TextField label="저장소 주소 (git)" value={d.repo} onChangeText={(repo) => set('repo', { repo })} placeholder="https://github.com/…" {...PLAIN} keyboardType="url" error={fieldError('repo')} />
          {fieldError('repo') ? null : <Text style={small}>{REPO_HINT} 작업자 컴퓨터의 git 인증(ssh 키, 자격 증명)으로 받아요.</Text>}
        </View>
        <View style={{ gap: space.xs }}>
          <TextField
            label={`저장소 규칙 (${LIMITS.rules}자까지, 비워도 돼요)`}
            value={d.rules}
            onChangeText={(rules) => set('rules', { rules })}
            placeholder="예: 커밋 전에 pnpm test를 돌린다."
            multiline
            textAlignVertical="top"
            style={{ minHeight: 120, paddingVertical: space.md }}
            error={fieldError('rules')}
          />
          <Text style={small}>작업할 때마다 작업 지시와 함께 전해요. 저장소 안의 규칙 문서도 따로 읽어요.</Text>
        </View>

        <View>
          <SectionTitle title="맡을 컴퓨터" count={picked.length} />
          <Text style={small}>고른 컴퓨터 가운데 켜져 있고 한가한 컴퓨터가 작업을 받아요. 하나가 꺼지면 다른 컴퓨터가 이어받아요.</Text>
          {workers.length ? (
            workers.map((w) => (
              <View key={w.id} style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 44, borderBottomWidth: 1, borderBottomColor: c.line }}>
                <Text style={[text.body, { color: c.ink, flex: 1 }]} numberOfLines={1}>
                  {w.name}
                </Text>
                <Text style={small}>{w.online ? '켜짐' : '꺼짐'}</Text>
                <Toggle label={`${w.name}에게 맡기기`} value={d.workerIds.includes(w.id)} onChange={(on) => set('workers', { workerIds: toggleWorker(picked, w.id, on) })} />
              </View>
            ))
          ) : (
            <Text style={[...small, { paddingTop: space.sm }]}>등록한 컴퓨터가 없어요. 개발 화면에서 먼저 컴퓨터를 등록해요.</Text>
          )}
          <ErrorText message={fieldError('workers')} />
        </View>

        <ErrorText message={p.error?.at === 'save' && !p.error.field ? p.error.text : null} />
        <Button label={p.project ? '저장' : '추가'} onPress={save} loading={p.busy === 'save'} />

        {p.project ? (
          <View style={{ paddingTop: space.xl, gap: space.sm }}>
            {confirming ? (
              <>
                <Text style={[text.small, { color: c.ink }]}>이 프로젝트를 지울까요? 이 프로젝트의 작업 기록도 함께 지워지고 되돌릴 수 없어요. 저장소와 이미 올린 작업 브랜치는 그대로예요.</Text>
                <Button label="프로젝트 지우기" variant="danger" onPress={() => void p.remove().then((ok) => ok && goBack('/dev'))} loading={p.busy === 'remove'} />
                <ErrorText message={p.error?.at === 'remove' ? p.error.text : null} />
                <Button label="그만두기" variant="outline" onPress={() => setConfirming(false)} />
              </>
            ) : (
              <Button label="프로젝트 지우기" variant="outline" onPress={() => setConfirming(true)} />
            )}
          </View>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
