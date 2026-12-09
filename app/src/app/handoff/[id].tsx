import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, KeyboardAvoidingView, Pressable, ScrollView, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { parseFocusId } from '@/features/approvals/format';
import { useAuth } from '@/features/auth/auth';
import { type Handoff, useHandoff, useHandoffAction, useHandoffInput } from '@/features/browser/hooks';
import { KEY_BUTTONS, secondsLeft, textInput, warnSoon } from '@/features/browser/input';
import { LiveScreen } from '@/features/browser/LiveScreen';
import { ENDED_TEXT, isOpen } from '@/features/browser/state';
import { useBotNames } from '@/features/chat/chat';
import { radius, space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText, goBack, ScreenHeader } from '@/shared/ui/ui';
import { useNow } from '@/shared/ui/useNow';

/**
 * 넘겨받기 화면(잡은 뒤): 봇 브라우저 화면을 보며 누르고, 글·키를 보내고, 다 하면 돌려준다.
 * 사람이 쓴 글은 이 화면 지역 상태에만 두고 보내면 비운다(로그·저장소·공유 상태에 넣지 않는다).
 */
export default function HandoffScreen() {
  const c = useTheme();
  const params = useLocalSearchParams<{ id?: string }>();
  const id = parseFocusId(params.id);
  const { token } = useAuth();
  const botName = useBotNames();
  const { handoff, missing } = useHandoff(id);
  const action = useHandoffAction(id ?? 0);
  const { height: windowHeight } = useWindowDimensions();
  const [focused, setFocused] = useState(true);
  const [foreground, setForeground] = useState(AppState.currentState !== 'background');
  const [draft, setDraft] = useState('');
  /** 돌려주기 전에 보내던 입력을 기다리는 중. 그사이 새 입력·버튼을 막는다(돌려준 뒤에 닿으면 not_active가 된다). */
  const [closing, setClosing] = useState<'done' | 'deny' | null>(null);
  const closingRef = useRef(false);
  /** 화면을 받는 중인지. 다른 기기에서 열렸거나 끊기면 다시 연결해 새 프레임을 받을 때까지 글·키·스크롤도 보내지 않는다. */
  const [live, setLive] = useState(false);
  const { send, ended: onEnd, reload, flush, cancel, error, setError } = useHandoffInput(id);

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setForeground(s === 'active'));
    return () => sub.remove();
  }, []);

  const liveRef = useRef(false);
  const onLive = useCallback((on: boolean) => {
    liveRef.current = on;
    setLive(on);
    // 화면이 멈추면 아직 보내지 않은 입력을 버린다(다른 기기가 조작하는 브라우저에 가지 않게).
    if (!on) cancel();
  }, [cancel]);

  const onTap = useCallback(
    (r: { x: number; y: number }) => {
      if (!closingRef.current && liveRef.current) send({ type: 'click', ...r });
    },
    [send],
  );

  function sendText() {
    if (!liveRef.current) return;
    const made = textInput(draft);
    if ('error' in made) return setError(made.error);
    setDraft('');
    send(made.input);
  }

  async function finish(what: 'done' | 'deny') {
    setDraft('');
    // 돌려주기는 보내던 입력이 서버에 닿은 뒤에 보낸다(마지막 입력이 빠진 채 봇에게 가지 않게).
    closingRef.current = true;
    setClosing(what);
    try {
      // 닿지 못한 입력이 있으면 돌려주지 않고 오류를 남긴다. 다시 입력하거나, 그대로 다시 누르면 돌려준다.
      if (what === 'done' && !(await flush()))
        return setError('보내지 못한 입력이 있어 돌려주지 않았어요. 다시 입력하거나, 그대로 돌려주려면 한 번 더 누르세요.');
      // 이번 요청이 실패하면 그 이유가 보이게 이전 안내를 지운다.
      setError(null);
      const h = what === 'done' ? await action.done() : await action.deny();
      if (h) goBack('/approvals');
    } finally {
      closingRef.current = false;
      setClosing(null);
    }
  }

  if (!handoff || !token) {
    return (
      <Shell>
        {missing || id === null ? (
          <Text style={[text.body, { color: c.muted, padding: space.lg }]}>찾는 넘겨받기 요청이 없어요. 이미 끝났을 수 있어요.</Text>
        ) : (
          <ActivityIndicator color={c.accent} style={{ padding: space.xl }} />
        )}
      </Shell>
    );
  }

  const name = botName(handoff.botId);
  if (!isOpen(handoff.status)) {
    return (
      <Shell>
        <View style={{ padding: space.lg, gap: space.lg }}>
          <Text style={[text.heading, { color: c.ink }]}>{handoff.site}</Text>
          <Text accessibilityRole="alert" style={[text.body, { color: c.ink }]}>
            {ENDED_TEXT[handoff.status as keyof typeof ENDED_TEXT]}
          </Text>
          <Button label="닫기" onPress={() => goBack('/approvals')} />
        </View>
      </Shell>
    );
  }

  if (handoff.status === 'pending') {
    return (
      <Shell>
        <View style={{ padding: space.lg, gap: space.lg }}>
          <Text style={[text.heading, { color: c.ink }]}>{handoff.site}</Text>
          <Text style={[text.body, { color: c.muted }]}>{name} 봇이 브라우저를 넘기려고 해요. 잡으면 화면이 보여요.</Text>
          <ErrorText message={action.error} />
          <Button label="잡기" loading={action.sending === 'start'} onPress={() => void action.start(false)} />
        </View>
      </Shell>
    );
  }

  const off = action.sending !== null || closing !== null;
  const inputOff = off || !live;
  return (
    <Shell>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md }} keyboardShouldPersistTaps="handled">
          <View style={{ gap: space.xs }}>
            <Text selectable style={[text.heading, { color: c.ink }]}>
              {handoff.site}
            </Text>
            <TimeLeft handoff={handoff} />
          </View>
          <LiveScreen id={handoff.id} token={token} open={focused && foreground} maxHeight={windowHeight * 0.55} onTap={onTap} onEnd={onEnd} onGone={reload} onLive={onLive} />
          <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'flex-end' }}>
            <TextInput
              value={draft}
              onChangeText={setDraft}
              placeholder="입력할 글"
              placeholderTextColor={c.muted}
              accessibilityLabel="브라우저에 입력할 글"
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              importantForAutofill="no"
              editable={!inputOff}
              maxLength={500}
              onSubmitEditing={sendText}
              style={[text.body, { flex: 1, minHeight: 48, borderRadius: radius.control, borderWidth: 1, borderColor: c.line, backgroundColor: c.surface, color: c.ink, paddingHorizontal: space.md }]}
            />
            <Button label="보내기" accessibilityLabel="글 보내기" onPress={sendText} disabled={!draft || inputOff} />
          </View>
          <ErrorText message={error ?? action.error} />
          <View accessibilityRole="toolbar" accessibilityLabel="키" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
            {KEY_BUTTONS.map((k) => (
              <Key key={k.key} label={k.label} a11y={`${k.label} 키`} disabled={inputOff} onPress={() => send({ type: 'key', key: k.key })} />
            ))}
            <Key label="위로 넘기기" a11y="화면 위로 넘기기" disabled={inputOff} onPress={() => send({ type: 'scroll', dy: -1 })} />
            <Key label="아래로 넘기기" a11y="화면 아래로 넘기기" disabled={inputOff} onPress={() => send({ type: 'scroll', dy: 1 })} />
          </View>
          <View style={{ flexDirection: 'row', gap: space.sm, paddingTop: space.sm }}>
            <View style={{ flex: 1 }}>
              <Button label="그만두기" variant="outline" accessibilityLabel="그만두기(거절)" loading={action.sending === 'deny'} disabled={off} onPress={() => void finish('deny')} />
            </View>
            <View style={{ flex: 1 }}>
              <Button label="돌려주기" accessibilityLabel={`${name}에게 돌려주기`} loading={action.sending === 'done' || closing === 'done'} disabled={off} onPress={() => void finish('done')} />
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  const c = useTheme();
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title="브라우저 넘겨받기" />
      {children}
    </SafeAreaView>
  );
}

/** 봇에게 돌아가기까지 남은 시간. 1초마다 이 줄만 다시 그린다. */
const TimeLeft = memo(function TimeLeft({ handoff }: { handoff: Handoff }) {
  const c = useTheme();
  const now = useNow(true, 1000);
  const { idle, hold } = secondsLeft(handoff, now);
  const soon = warnSoon({ idle, hold });
  return (
    <Text accessibilityLiveRegion={soon ? 'polite' : 'none'} style={[text.small, { color: soon ? c.danger : c.muted, fontVariant: ['tabular-nums'] }]}>
      {hold < idle ? `조작 시간이 ${hold}초 남았어요` : `입력이 없으면 ${idle}초 뒤 봇에게 돌아가요`}
    </Text>
  );
});

function Key({ label, a11y, disabled, onPress }: { label: string; a11y: string; disabled?: boolean; onPress: () => void }) {
  const c = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={a11y}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 44,
        minWidth: 44,
        justifyContent: 'center',
        paddingHorizontal: space.md,
        borderRadius: radius.control,
        borderWidth: 1,
        borderColor: c.line,
        backgroundColor: c.surface,
        opacity: disabled ? 0.4 : pressed ? 0.6 : 1,
      })}
    >
      <Text style={[text.small, { color: c.ink, fontWeight: '600' }]}>{label}</Text>
    </Pressable>
  );
}
