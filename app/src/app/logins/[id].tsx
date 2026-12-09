import { useLocalSearchParams, useNavigation } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { parseFocusId } from '@/features/approvals/format';
import { useBotNames } from '@/features/chat/chat';
import { useSavedLogin } from '@/features/logins/hooks';
import { afterRemove, historyLine, lastUsedText, SAVE_LABEL, savedState } from '@/features/logins/saved';
import { formatWhen } from '@/shared/format';
import { radius, space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText, goBack, LoadFailed, ScreenHeader, SectionTitle } from '@/shared/ui/ui';

/** 저장된 로그인 하나: 사이트, 봇, 저장 방식, 실패·멈춤, 사용 기록(언제·종류·결과). 지우기는 한 번 더 확인한다. */
export default function SavedLoginScreen() {
  const c = useTheme();
  const id = parseFocusId(useLocalSearchParams<{ id?: string }>().id);
  const botName = useBotNames();
  const { data, failed, reload, remove: removeSaved } = useSavedLogin(id);
  const [confirm, setConfirm] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 가려진 채 지웠으면 다시 읽기를 기다리지 않고 바로 '없는 저장 로그인'으로 보인다(다시 읽기가 실패해도).
  const [removed, setRemoved] = useState(false);
  // 화면이 다시 그려지기 전에 두 번 눌러도 한 번만 지우고 한 번만 돌아간다.
  const busy = useRef(false);
  // 지우는 사이 사용자가 뒤로 가 이 화면이 닫혔거나 가려졌으면, 응답이 와도 다시 뒤로 가지 않는다.
  const nav = useNavigation();
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const now = Date.now();

  async function remove() {
    if (busy.current) return;
    busy.current = true;
    setRemoving(true);
    setError(null);
    const next = afterRemove(await removeSaved(), shown.current, nav.isFocused());
    if (next === 'back') return goBack('/logins');
    if (next === 'stay') return;
    if (next === 'refresh') {
      // 가려진 채 지웠다: 확인창·로딩을 풀고 지운 것으로 표시해, 돌아오면 '없는 저장 로그인' 안내가 보이게 한다.
      setConfirm(false);
      setRemoving(false);
      busy.current = false;
      setRemoved(true);
      return;
    }
    setError('지우지 못했어요. 다시 해 주세요.');
    setRemoving(false);
    busy.current = false;
  }

  function showConfirm(open: boolean) {
    setError(null);
    setConfirm(open);
  }

  const l = removed ? undefined : data?.login;
  const state = l ? savedState(l) : null;
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title="저장된 로그인" />
      {!data ? (
        failed ? (
          <View style={{ paddingHorizontal: space.lg }}>
            <LoadFailed message="불러오지 못했어요." onRetry={reload} />
          </View>
        ) : (
          <ActivityIndicator color={c.accent} style={{ padding: space.xl }} />
        )
      ) : !l ? (
        <Text style={[text.body, { color: c.muted, padding: space.lg }]}>없는 저장 로그인이에요. 이미 지웠을 수 있어요.</Text>
      ) : (
        <ScrollView contentContainerStyle={{ padding: space.lg, paddingBottom: space.xxl, gap: space.xs }}>
          <Text selectable style={[text.title, { color: c.ink }]}>
            {l.site}
          </Text>
          <Text selectable style={[text.small, { color: c.muted }]}>
            {l.origin}
          </Text>
          <View style={{ gap: space.sm, paddingTop: space.lg }}>
            <Field label="봇" value={botName(l.botId)} />
            <Field label="저장 방식" value={SAVE_LABEL[l.save]} />
            <Field label="마지막 사용" value={lastUsedText(l, now)} />
            <Field label="처음 저장" value={formatWhen(l.createdAt, now)} />
            {state ? <Field label="상태" value={state.text} danger={state.strong} /> : null}
          </View>
          {l.blocked ? (
            <Text style={[text.small, { color: c.danger, paddingTop: space.sm }]}>연속으로 실패해 봇이 이 사이트에 로그인을 넣지 않아요. 지우면 멈춤이 풀려요.</Text>
          ) : null}

          <SectionTitle title="사용 기록" />
          {data.history === null ? (
            <Text style={[text.small, { color: c.muted }]}>사용 기록을 불러오지 못했어요.</Text>
          ) : data.history.length ? (
            data.history.map((r) => {
              const h = historyLine(r, now);
              return (
                <View key={r.id} accessibilityLabel={`${h.when} ${h.what} ${h.result}`} style={{ flexDirection: 'row', gap: space.md, paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: c.line }}>
                  <Text style={[text.small, { color: c.muted, flex: 1 }]}>{h.when}</Text>
                  <Text style={[text.small, { color: c.ink }]}>{h.what}</Text>
                  <Text style={[text.small, { color: h.failed ? c.danger : c.ink, fontWeight: '600', minWidth: space.xxl * 2, textAlign: 'right' }]}>{h.result}</Text>
                </View>
              );
            })
          ) : (
            <Text style={[text.small, { color: c.muted }]}>아직 기록이 없어요.</Text>
          )}

          <View style={{ gap: space.md, paddingTop: space.xl }}>
            {confirm ? (
              <View style={{ gap: space.md, padding: space.lg, borderWidth: 1, borderColor: c.danger, borderRadius: radius.card }}>
                <Text style={[text.heading, { color: c.ink }]}>{l.site} 저장 로그인을 지울까요?</Text>
                <Text style={[text.body, { color: c.ink }]}>
                  저장한 값과 실패 횟수를 지우고, {botName(l.botId)} 브라우저의 이 사이트 쿠키도 지워요. 멈춤이 풀리고, 다음에 봇이 로그인할 때 다시 물어요.
                </Text>
                <ErrorText message={error} />
                <View style={{ flexDirection: 'row', gap: space.sm }}>
                  <View style={{ flex: 1 }}>
                    <Button label="취소" variant="outline" disabled={removing} onPress={() => showConfirm(false)} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Button label="지우기" variant="danger" accessibilityLabel={`${l.site} 저장 로그인 지우기 확인`} loading={removing} onPress={() => void remove()} />
                  </View>
                </View>
              </View>
            ) : (
              <Button label="저장 로그인 지우기" variant="outline" onPress={() => showConfirm(true)} />
            )}
          </View>
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

function Field({ label, value, danger }: { label: string; value: string; danger?: boolean }) {
  const c = useTheme();
  return (
    <View style={{ flexDirection: 'row', gap: space.md }}>
      <Text style={[text.small, { color: c.muted, width: space.xxl * 3 }]}>{label}</Text>
      <Text style={[text.small, { color: danger ? c.danger : c.ink, flex: 1, fontWeight: danger ? '600' : '400' }]}>{value}</Text>
    </View>
  );
}
