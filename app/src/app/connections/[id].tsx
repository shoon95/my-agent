import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Notice } from '@/features/bots/parts';
import { authOf, checkAuth, checkName, type ConnectionErrors, DEFAULT_HEADER, FETCH_TEXT, isFetchProblem } from '@/features/connections/form';
import { connectionView, GOOGLE_APPROVAL_TEXT, GOOGLE_STATUS_TEXT, googleErrorText, rowView } from '@/features/connections/google';
import { useConnection } from '@/features/connections/hooks';
import { isOAuthOutcome, OAUTH_TEXT } from '@/features/connections/oauth';
import { connectionMeta, PLAIN, Tag, ToolItem } from '@/features/connections/parts';
import { Toggle } from '@/features/routines/parts';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText, goBack, LoadFailed, ScreenHeader, SectionTitle, TextField } from '@/shared/ui/ui';

/**
 * 연결 화면(connections/3): 켜기·끄기, 쓰는 봇, 받아 온 도구와 다시 받기, 이름 바꾸기, 인증(로그인·토큰), 연결 끊기.
 * 추가 화면에서 오면 ?added=ok(추가함) 또는 ?added=<까닭>(추가했지만 도구 목록을 받지 못함)이 붙는다.
 * 앱 링크로 로그인을 마친 oauth 화면에서 오면 ?oauth=<결과>&problem=<까닭>이 붙는다.
 * 목록에서 Google 계정을 연결하고 오면 같은 ?oauth=<결과>에 로그인 실패 코드(?code=)가 붙을 수 있다.
 * Google 연결은 주소 대신 계정 이메일을 보이고, 토큰·도구 목록 다시 받기가 없다(connectionView).
 * 켜기·봇 고르기는 누르면 바로 저장한다.
 */
export default function ConnectionScreen() {
  const c = useTheme();
  const params = useLocalSearchParams<{ id: string; added?: string; oauth?: string; problem?: string; code?: string }>();
  const k = useConnection(Number(params.id), isFetchProblem(params.added) ? params.added : null);
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title={k.connection?.name ?? '연결'} />
      {k.connection && k.bots ? (
        <Body k={k} added={params.added} oauth={params.oauth} problem={params.problem} code={params.code} />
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

function Body({ k, added, oauth, problem, code }: { k: ReturnType<typeof useConnection>; added?: string; oauth?: string; problem?: string; code?: string }) {
  const c = useTheme();
  const conn = k.connection as NonNullable<typeof k.connection>;
  const bots = k.bots ?? [];
  const [name, setName] = useState(conn.name);
  const [nameError, setNameError] = useState<string | null>(null);
  const [token, setToken] = useState<{ header: string; token: string } | null>(null);
  const [tokenErrors, setTokenErrors] = useState<ConnectionErrors>({});
  const [notice, setNotice] = useState<string | null>(added === 'ok' ? '추가했어요. 이 연결을 쓸 봇을 골라 주세요.' : null);
  const [confirming, setConfirming] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  /** 로그인을 마치지 못한 결과(창을 닫음·취소·시간 지남) */
  const [loginNote, setLoginNote] = useState<string | null>(null);
  const o = connectionView(conn, k.problem);
  const { loggedIn } = k;

  // oauth 화면(앱 링크)이 로그인을 마치고 돌려보냈을 때. 반영한 뒤 주소 값을 비워야
  // 같은 화면에서 다시 로그인해 같은 결과로 돌아와도 값이 바뀌어 이 효과가 다시 돈다.
  useEffect(() => {
    if (!isOAuthOutcome(oauth)) return;
    if (oauth === 'connected') (loggedIn(isFetchProblem(problem) ? problem : null), setNotice(OAUTH_TEXT.connected), setLoginNote(null));
    else setLoginNote(code ? googleErrorText(code, OAUTH_TEXT[oauth]) : OAUTH_TEXT[oauth]);
    router.setParams({ oauth: undefined, problem: undefined, code: undefined });
  }, [oauth, problem, code, loggedIn]);

  async function login() {
    setLoginNote(null);
    setNotice(null);
    const out = await k.login();
    if (out === 'connected') setNotice(OAUTH_TEXT.connected);
    else if (out) setLoginNote(OAUTH_TEXT[out]);
  }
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
  /** Google이 로그인을 더 이어 주지 않을 때는 까닭을 다시 로그인 버튼 바로 아래(위쪽)에 보인다 */
  const reauthOnTop = o.google && o.status === GOOGLE_STATUS_TEXT.reauth && !k.problem;
  const loginMessage = <ErrorText message={loginNote ?? errorAt('login')} />;
  const loginButton = o.login ? (
    <>
      <Button label={o.login} variant={o.loginPrimary ? 'fill' : 'outline'} onPress={() => void login()} loading={k.busy === 'login'} />
      {k.busy === 'login' ? <Text style={[text.small, { color: c.muted }]}>{o.loginHint}</Text> : null}
      {loginMessage}
    </>
  ) : null;
  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} keyboardShouldPersistTaps="handled">
        {k.failed ? <LoadFailed message="새로 불러오지 못했어요. 보이는 내용은 예전 것일 수 있어요." onRetry={k.reload} /> : null}
        <Text style={[text.body, { color: c.ink }]}>{rowView(conn).subtitle}</Text>
        <Text style={[text.small, { color: c.muted }]}>{connectionMeta(conn, used, Date.now())}</Text>
        <Notice message={notice} />
        {k.problem ? <ErrorText message={`${added && added !== 'ok' && !conn.tools ? '추가했지만 도구 목록을 받지 못했어요. ' : ''}${FETCH_TEXT[k.problem]}`} /> : null}
        {/* 인증을 거절당했거나 다시 로그인해야 하면 로그인 버튼을 위에 바로 둔다 */}
        {o.loginPrimary ? loginButton : null}
        {/* Google이 로그인을 더 이어 주지 않을 때는 까닭을 버튼 바로 아래에 둔다 */}
        {reauthOnTop ? <ErrorText message={o.authText} /> : null}
        {/* 연결은 됐지만 동의 화면에서 뺀 서비스가 있으면 다시 로그인 버튼 바로 아래에 둔다 */}
        <ErrorText message={o.missing} />
        {/* 로그인 버튼이 없을 때(이미 연결됨) 앱 링크로 온 결과는 위에 보인다 */}
        {o.login ? null : loginMessage}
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

        <SectionTitle title={o.google ? '봇이 할 수 있는 일' : '도구'} count={conn.tools?.length} />
        {conn.tools === null ? (
          <Text style={[text.small, { color: c.muted }]}>아직 도구 목록을 받지 못했어요.</Text>
        ) : conn.tools.length ? (
          conn.tools.map((t) => <ToolItem key={t.name} tool={t} kind={conn.kind} />)
        ) : (
          <Text style={[text.small, { color: c.muted }]}>이 서버는 도구를 하나도 알려 주지 않았어요.</Text>
        )}
        {o.google ? <Text style={[text.small, { color: c.muted }]}>{GOOGLE_APPROVAL_TEXT}</Text> : null}
        {o.refresh ? (
          <>
            <Button label="도구 목록 다시 받기" variant="outline" onPress={() => void k.refresh().then((ok) => ok && setNotice(null))} loading={k.busy === 'refresh'} />
            <ErrorText message={errorAt('refresh')} />
          </>
        ) : null}

        <SectionTitle title="이름" />
        <TextField label="이름" value={name} onChangeText={(v) => (setName(v), setNameError(null), k.clearError())} error={nameError ?? (k.error?.at === 'name' ? k.error.text : null)} />
        <Button label="이름 저장" variant="outline" onPress={rename} loading={k.busy === 'name'} />

        <SectionTitle title={o.google ? 'Google 계정' : '인증'} />
        {o.authText !== null ? (
          <>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 44 }}>
              <Text style={[text.body, { color: c.ink, flex: 1 }]} numberOfLines={1}>
                {conn.oauth?.account ?? 'Google 계정'}
              </Text>
              <Tag label={o.status ?? ''} strong={o.loginPrimary} />
            </View>
            {/* 같은 까닭을 위에 이미 보였으면 되풀이하지 않는다 */}
            {reauthOnTop ? null : <Text style={[text.small, { color: c.muted }]}>{o.authText}</Text>}
          </>
        ) : conn.oauth ? (
          <>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 44 }}>
              <Text style={[text.body, { color: c.ink, flex: 1 }]}>서비스 로그인</Text>
              <Tag label={o.status ?? ''} strong={o.loginPrimary} />
            </View>
            <Text style={[text.small, { color: c.muted }]}>
              {o.loginPrimary
                ? '서비스가 로그인을 더 이어 주지 않아요. 다시 로그인하기 전까지 봇이 이 서비스를 쓰지 못해요.'
                : '서비스에 로그인해 연결했어요. 로그인이 끝나지 않게 서버가 알아서 이어 가요.'}{' '}
              토큰으로 바꾸려면 먼저 로그인 연결을 끊어요.
            </Text>
          </>
        ) : (
          <Text style={[text.small, { color: c.muted }]}>
            {conn.auth ? `${conn.auth.header} 헤더에 토큰을 담아 보내요${conn.auth.hint ? ` (끝 ${conn.auth.hint})` : ''}.` : '토큰 없이 연결해요.'} 서비스가 로그인을 지원하면 로그인으로
            연결할 수 있어요. 주소는 바꿀 수 없어요. 바꾸려면 끊고 다시 추가해요.
          </Text>
        )}
        {o.loginPrimary ? null : loginButton}
        {o.token ? (
          token ? (
            <>
              <TextField label="헤더 이름" value={token.header} onChangeText={(header) => (setToken({ ...token, header }), setTokenErrors({}), k.clearError())} {...PLAIN} error={fieldError('header')} />
              <TextField label="새 토큰" value={token.token} onChangeText={(v) => (setToken({ ...token, token: v }), setTokenErrors({}), k.clearError())} secureTextEntry {...PLAIN} error={fieldError('token')} />
              <ErrorText message={errorAt('token')} />
              <Button label="토큰 저장" onPress={saveToken} loading={k.busy === 'token'} />
              <Button label="그만두기" variant="outline" onPress={() => setToken(null)} />
            </>
          ) : (
            <Button label={conn.auth ? '토큰 바꾸기' : '토큰 넣기'} variant="outline" onPress={() => setToken({ header: conn.auth?.header ?? DEFAULT_HEADER, token: '' })} />
          )
        ) : null}
        {o.disconnect ? (
          confirmLogout ? (
            <>
              <Text style={[text.small, { color: c.ink }]}>로그인 연결을 끊을까요? 서비스에 로그인 폐기를 알리고, 다시 로그인하기 전까지 봇이 이 서비스를 쓰지 못해요.</Text>
              <Button label="로그인 연결 끊기" variant="danger" onPress={() => void k.logout().then((ok) => ok && (setConfirmLogout(false), setNotice('로그인 연결을 끊었어요.')))} loading={k.busy === 'logout'} />
              <ErrorText message={errorAt('logout')} />
              <Button label="그만두기" variant="outline" onPress={() => setConfirmLogout(false)} />
            </>
          ) : (
            <Button label="로그인 연결 끊기" variant="outline" onPress={() => (setConfirmLogout(true), setNotice(null))} />
          )
        ) : null}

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
