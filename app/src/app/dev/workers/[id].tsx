import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Notice } from '@/features/bots/parts';
import { checkName, lastSignal, workerInfoText } from '@/features/dev/form';
import { useWorker } from '@/features/dev/hooks';
import { StatusTag, TokenPanel } from '@/features/dev/parts';
import { space, text, useTheme } from '@/shared/ui/theme';
import { useNow } from '@/shared/ui/useNow';
import { Button, ErrorText, goBack, LoadFailed, ScreenHeader, SectionTitle, TextField } from '@/shared/ui/ui';

/** 컴퓨터(dev/workers/x): 켜짐·꺼짐과 마지막 신호, 맡은 프로젝트, 이름 바꾸기, 토큰 다시 만들기, 지우기 */
export default function WorkerScreen() {
  const c = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const w = useWorker(Number(id));
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title={w.worker?.name ?? '컴퓨터'} />
      {w.worker ? (
        <Body w={w} />
      ) : w.failed ? (
        <View style={{ paddingHorizontal: space.lg }}>
          <LoadFailed message="컴퓨터를 불러오지 못했어요." onRetry={w.reload} />
        </View>
      ) : w.missing ? (
        <Text style={[text.body, { color: c.muted, padding: space.lg }]}>없는 컴퓨터예요. 이미 지웠을 수 있어요.</Text>
      ) : (
        <ActivityIndicator color={c.accent} style={{ padding: space.xl }} />
      )}
    </SafeAreaView>
  );
}

function Body({ w }: { w: ReturnType<typeof useWorker> }) {
  const c = useTheme();
  const worker = w.worker as NonNullable<typeof w.worker>;
  const now = useNow(true, 30_000);
  const [name, setName] = useState(worker.name);
  const [nameError, setNameError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'token' | 'remove' | null>(null);
  const errorAt = (at: NonNullable<typeof w.busy>) => (w.error?.at === at && !w.error.field ? w.error.text : null);
  const small = [text.small, { color: c.muted }];
  const info = workerInfoText(worker.info);

  async function rename() {
    const bad = checkName(name, '컴퓨터');
    setNameError(bad);
    if (!bad && name.trim() !== worker.name && (await w.rename(name.trim()))) setNotice('이름을 바꿨어요.');
  }

  if (token) {
    return (
      <ScrollView contentContainerStyle={{ padding: space.lg, paddingBottom: space.xxl }}>
        <Text style={[...small, { paddingBottom: space.md }]}>새 토큰을 만들었어요. 예전 토큰으로 켜 둔 작업자는 끊겼어요. 설정 파일의 토큰을 바꾸고 작업자를 다시 켜 주세요.</Text>
        <TokenPanel token={token} onDone={() => setToken(null)} />
      </ScrollView>
    );
  }

  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} keyboardShouldPersistTaps="handled">
        {w.failed ? <LoadFailed message="새로 불러오지 못했어요. 보이는 내용은 예전 것일 수 있어요." onRetry={w.reload} /> : null}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
          <StatusTag label={worker.online ? '켜짐' : '꺼짐'} tone={worker.online ? 'accent' : 'muted'} />
          <Text style={small}>{lastSignal(worker, now)}</Text>
        </View>
        <Text style={small}>
          {worker.online
            ? '작업자가 30초마다 신호를 보내고 있어요. 프로젝트 작업을 받을 수 있어요.'
            : worker.lastSeenAt === null
              ? '이 컴퓨터에서 작업자를 켜면 켜짐으로 바뀌어요.'
              : '신호가 90초 넘게 없으면 꺼짐이에요. 하던 작업은 같은 프로젝트의 다른 컴퓨터가 이어받아요.'}
        </Text>
        {info ? <Text style={small}>{info}</Text> : null}
        <Notice message={notice} />

        <SectionTitle title="맡은 프로젝트" count={w.projects.length} />
        <Text style={small}>{w.projects.length ? w.projects.map((p) => p.name).join(', ') : '아직 없어요. 프로젝트 화면에서 이 컴퓨터를 골라요.'}</Text>

        <SectionTitle title="이름" />
        <TextField label="이름" value={name} onChangeText={(v) => (setName(v), setNameError(null), w.clearError())} error={nameError ?? (w.error?.at === 'name' ? w.error.text : null)} />
        <Button label="이름 저장" variant="outline" onPress={rename} loading={w.busy === 'name'} />

        <SectionTitle title="토큰" />
        {confirm === 'token' ? (
          <>
            <Text style={[text.small, { color: c.ink }]}>새 토큰을 만들면 지금 토큰은 바로 쓸 수 없고, 켜 둔 작업자도 끊겨요.</Text>
            <Button label="새 토큰 만들기" onPress={() => void w.rotate().then((t) => t && (setConfirm(null), setToken(t)))} loading={w.busy === 'token'} />
            <ErrorText message={errorAt('token')} />
            <Button label="그만두기" variant="outline" onPress={() => setConfirm(null)} />
          </>
        ) : (
          <Button label="토큰 다시 만들기" variant="outline" onPress={() => setConfirm('token')} />
        )}

        <View style={{ paddingTop: space.xl, gap: space.sm }}>
          {confirm === 'remove' ? (
            <>
              <Text style={[text.small, { color: c.ink }]}>이 컴퓨터를 지울까요? 토큰이 바로 끊기고 프로젝트에서도 빠져요. 되돌릴 수 없어요.</Text>
              <Button label="컴퓨터 지우기" variant="danger" onPress={() => void w.remove().then((ok) => ok && goBack('/dev'))} loading={w.busy === 'remove'} />
              <ErrorText message={errorAt('remove')} />
              <Button label="그만두기" variant="outline" onPress={() => setConfirm(null)} />
            </>
          ) : (
            <Button label="컴퓨터 지우기" variant="outline" onPress={() => setConfirm('remove')} />
          )}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
