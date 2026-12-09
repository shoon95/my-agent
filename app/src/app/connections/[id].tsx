import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Notice } from '@/features/bots/parts';
import { authOf, checkAuth, checkName, type ConnectionErrors, DEFAULT_HEADER, FETCH_TEXT, hostOf, isFetchProblem } from '@/features/connections/form';
import { useConnection } from '@/features/connections/hooks';
import { connectionMeta, PLAIN, ToolItem } from '@/features/connections/parts';
import { Toggle } from '@/features/routines/parts';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText, goBack, LoadFailed, ScreenHeader, SectionTitle, TextField } from '@/shared/ui/ui';

/**
 * 연결 화면(connections/3): 켜기·끄기, 쓰는 봇, 받아 온 도구와 다시 받기, 이름·토큰 바꾸기, 연결 끊기.
 * 추가 화면에서 오면 ?added=ok(추가함) 또는 ?added=<까닭>(추가했지만 도구 목록을 받지 못함)이 붙는다.
 * 켜기·봇 고르기는 누르면 바로 저장한다.
 */
export default function ConnectionScreen() {
  const c = useTheme();
  const params = useLocalSearchParams<{ id: string; added?: string }>();
  const k = useConnection(Number(params.id), isFetchProblem(params.added) ? params.added : null);
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title={k.connection?.name ?? '연결'} />
      {k.connection && k.bots ? (
        <Body k={k} added={params.added} />
      ) : k.failed ? (
        <View style={{ paddingHorizontal: space.lg }}>
          <LoadFailed message="연결을 불러오지 못했어요." onRetry={k.reload} />
        </View>
      ) : k.missing ? (
        <Text style={[text.body, { color: c.muted, padding: space.lg }]}>없는 연결이에요. 이미 끊었을 수 있어요.</Text>
      ) : (
        <ActivityIndicator color={c.accent} style={{ padding: space.xl }} />
      )}
    </SafeAreaView>
  );
}

function Body({ k, added }: { k: ReturnType<typeof useConnection>; added?: string }) {
  const c = useTheme();
  const conn = k.connection as NonNullable<typeof k.connection>;
  const bots = k.bots ?? [];
  const [name, setName] = useState(conn.name);
  const [nameError, setNameError] = useState<string | null>(null);
  const [token, setToken] = useState<{ header: string; token: string } | null>(null);
  const [tokenErrors, setTokenErrors] = useState<ConnectionErrors>({});
  const [notice, setNotice] = useState<string | null>(added === 'ok' ? '추가했어요. 이 연결을 쓸 봇을 골라 주세요.' : null);
  const [confirming, setConfirming] = useState(false);
  const errorAt = (at: NonNullable<typeof k.busy>) => (k.error?.at === at && !k.error.field ? k.error.text : null);
  const fieldError = (f: 'header' | 'token') => tokenErrors[f] ?? (k.error?.at === 'token' && k.error.field === f ? k.error.text : null);

  async function rename() {
    const bad = checkName(name);
    setNameError(bad);
    if (bad || name.trim() === conn.name) return;
    if (await k.rename(name.trim())) setNotice('이름을 바꿨어요.');
  }

  async function saveToken() {
    if (!token) return;
    const found = checkAuth(token.header, token.token);
    setTokenErrors(found);
    if (Object.keys(found).length) return;
    if (await k.changeToken(authOf(token.header, token.token))) (setToken(null), setNotice('토큰을 바꾸고 도구 목록을 다시 받았어요.'));
  }

  const used = bots.filter((b) => b.connectionIds.includes(conn.id)).length;
  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} keyboardShouldPersistTaps="handled">
        {k.failed ? <LoadFailed message="새로 불러오지 못했어요. 보이는 내용은 예전 것일 수 있어요." onRetry={k.reload} /> : null}
        <Text style={[text.body, { color: c.ink }]}>{hostOf(conn.url)}</Text>
        <Text style={[text.small, { color: c.muted }]}>{connectionMeta(conn, used, Date.now())}</Text>
        <Notice message={notice} />
        {k.problem ? <ErrorText message={`${added && added !== 'ok' && !conn.tools ? '추가했지만 도구 목록을 받지 못했어요. ' : ''}${FETCH_TEXT[k.problem]}`} /> : null}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 44 }}>
          <View style={{ flex: 1, gap: space.xs }}>
            <Text style={[text.body, { color: c.ink }]}>사용</Text>
            <Text style={[text.small, { color: c.muted }]}>{conn.enabled ? '고른 봇이 이 연결의 도구를 써요.' : '꺼 두면 어느 봇도 이 연결을 쓰지 않아요.'}</Text>
          </View>
          <Toggle label={`${conn.name} 사용`} value={conn.enabled} disabled={k.busy !== null} onChange={(v) => void k.setEnabled(v)} />
        </View>
        <ErrorText message={errorAt('enabled')} />

        <SectionTitle title="쓰는 봇" count={used} />
        <Text style={[text.small, { color: c.muted }]}>켠 봇만 이 연결을 써요. 도구마다 바로 쓸지 내 승인을 받을지는 봇 설정의 연결에서 정해요.</Text>
        {bots.map((b) => (
          <View key={b.id} style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 44, borderBottomWidth: 1, borderBottomColor: c.line }}>
            <Text style={[text.body, { color: c.ink, flex: 1 }]} numberOfLines={1}>
              {b.name}
            </Text>
            <Toggle label={`${b.name}에게 켜기`} value={b.connectionIds.includes(conn.id)} disabled={b.id in k.pending} onChange={(v) => void k.toggleBot(b, v)} />
          </View>
        ))}
        <ErrorText message={k.botError} />

        <SectionTitle title="도구" count={conn.tools?.length} />
        {conn.tools === null ? (
          <Text style={[text.small, { color: c.muted }]}>아직 도구 목록을 받지 못했어요.</Text>
        ) : conn.tools.length ? (
          conn.tools.map((t) => <ToolItem key={t.name} tool={t} />)
        ) : (
          <Text style={[text.small, { color: c.muted }]}>이 서버는 도구를 하나도 알려 주지 않았어요.</Text>
        )}
        <Button label="도구 목록 다시 받기" variant="outline" onPress={() => void k.refresh().then((ok) => ok && setNotice(null))} loading={k.busy === 'refresh'} />
        <ErrorText message={errorAt('refresh')} />

        <SectionTitle title="이름" />
        <TextField label="이름" value={name} onChangeText={(v) => (setName(v), setNameError(null), k.clearError())} error={nameError ?? (k.error?.at === 'name' ? k.error.text : null)} />
        <Button label="이름 저장" variant="outline" onPress={rename} loading={k.busy === 'name'} />

        <SectionTitle title="인증" />
        <Text style={[text.small, { color: c.muted }]}>
          {conn.auth ? `${conn.auth.header} 헤더에 토큰을 담아 보내요${conn.auth.hint ? ` (끝 ${conn.auth.hint})` : ''}.` : '토큰 없이 연결해요.'} 주소는 바꿀 수 없어요. 바꾸려면 끊고 다시 추가해요.
        </Text>
        {token ? (
          <>
            <TextField label="헤더 이름" value={token.header} onChangeText={(header) => (setToken({ ...token, header }), setTokenErrors({}), k.clearError())} {...PLAIN} error={fieldError('header')} />
            <TextField label="새 토큰" value={token.token} onChangeText={(v) => (setToken({ ...token, token: v }), setTokenErrors({}), k.clearError())} secureTextEntry {...PLAIN} error={fieldError('token')} />
            <ErrorText message={errorAt('token')} />
            <Button label="토큰 저장" onPress={saveToken} loading={k.busy === 'token'} />
            <Button label="그만두기" variant="outline" onPress={() => setToken(null)} />
          </>
        ) : (
          <Button label={conn.auth ? '토큰 바꾸기' : '토큰 넣기'} variant="outline" onPress={() => setToken({ header: conn.auth?.header ?? DEFAULT_HEADER, token: '' })} />
        )}

        <View style={{ paddingTop: space.xl, gap: space.sm }}>
          {confirming ? (
            <>
              <Text style={[text.small, { color: c.ink }]}>이 연결을 끊을까요? 저장한 토큰도 지우고, 쓰던 봇들도 더는 이 서비스를 쓰지 못해요. 되돌릴 수 없어요.</Text>
              <Button label="연결 끊기" variant="danger" onPress={() => void k.remove().then((ok) => ok && goBack('/connections'))} loading={k.busy === 'remove'} />
              <ErrorText message={errorAt('remove')} />
              <Button label="그만두기" variant="outline" onPress={() => setConfirming(false)} />
            </>
          ) : (
            <Button label="연결 끊기" variant="outline" onPress={() => setConfirming(true)} />
          )}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
