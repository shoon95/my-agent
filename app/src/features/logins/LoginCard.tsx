import { memo } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { timeLeft } from '@/features/approvals/format';
import { radius, space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText, TextField } from '@/shared/ui/ui';
import { useNow } from '@/shared/ui/useNow';
import { type LoginRequestStatus, MAX_LOGIN_FAILURES, type SaveMode } from './api';
import { fieldLabel, needsUsername } from './form';
import { useLoginAnswer } from './hooks';
import { type LoginEntry, shownLoginStatus } from './state';

const STATUS: Record<LoginRequestStatus, string> = {
  pending: '기다리는 중',
  answered: '넣는 중',
  succeeded: '됐어요',
  failed: '실패',
  denied: '거절함',
  expired: '만료됨',
};

const SAVE_OPTIONS: { value: SaveMode; title: string; hint: string }[] = [
  { value: 'session', title: '로그인 상태만 기억', hint: '비밀번호는 넣고 바로 잊어요. 로그인이 풀리면 다시 물어요.' },
  { value: 'password', title: '비밀번호도 저장', hint: '서버에 암호화해 두고, 로그인이 풀리면 봇이 다시 넣어요.' },
];

/**
 * 봇 브라우저의 로그인·인증 코드 요청 카드. 사이트 주소(origin)를 가장 크게 보여 사용자가 어디에 넣는지 확인하게 한다.
 * 입력값은 카드 안에만 있고 보내면 바로 비운다. 봇 대화와 승인 화면이 같이 쓴다.
 */
export const LoginCard = memo(function LoginCard(props: { request: LoginEntry; botName: string; focused?: boolean }) {
  const { request: r, botName, focused } = props;
  const c = useTheme();
  const now = useNow(r.status === 'pending');
  const status = shownLoginStatus(r, now);
  const isCode = r.kind === 'code';
  const what = isCode ? '인증 코드' : '로그인';

  return (
    <View
      accessibilityLabel={`${botName}의 ${what} 요청, ${r.origin}, ${STATUS[status]}`}
      style={{
        backgroundColor: c.surface,
        borderWidth: focused ? 2 : 1,
        borderColor: focused ? c.accent : c.line,
        borderRadius: radius.card,
        padding: space.lg,
        gap: space.md,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: space.sm }}>
        <Text style={[text.small, { color: c.muted, flex: 1 }]}>
          {botName}의 {what} 요청
        </Text>
        <Text style={[text.small, { color: status === 'pending' ? c.accent : c.muted, fontWeight: '600' }]}>
          {status === 'pending' ? (timeLeft(r.expiresAt, now) ?? STATUS.expired) : STATUS[status]}
        </Text>
      </View>
      <View style={{ gap: space.xs }}>
        <Text selectable accessibilityLabel={`사이트 ${r.origin}`} style={[text.title, { color: c.ink }]}>
          {r.origin}
        </Text>
        {status === 'pending' ? (
          <Text style={[text.body, { color: c.ink }]}>
            {isCode ? '이 사이트가 일회용 인증 코드를 물어요. 주소가 맞는지 먼저 확인해 주세요.' : '이 사이트에 로그인하려고 해요. 주소가 맞는지 먼저 확인해 주세요.'}
          </Text>
        ) : null}
        {r.title ? (
          <Text style={[text.small, { color: c.muted }]} numberOfLines={2}>
            페이지가 적은 제목: {r.title}
          </Text>
        ) : null}
      </View>
      {status === 'pending' && r.failures > 0 ? (
        <Text style={[text.small, { color: c.danger }]}>
          이 사이트는 지금 연속 {r.failures}번 실패했어요. {MAX_LOGIN_FAILURES}번이면 멈춰요.
        </Text>
      ) : null}
      {status === 'pending' ? <AnswerForm request={r} /> : <Outcome request={r} status={status} />}
    </View>
  );
});

function AnswerForm({ request: r }: { request: LoginEntry }) {
  const c = useTheme();
  const { form, set, send, deny, sending, error } = useLoginAnswer(r);
  const off = sending !== null;
  return (
    <View style={{ gap: space.md }}>
      {r.kind === 'code' ? (
        <TextField
          label={fieldLabel(r, 'code')}
          accessibilityLabel={`${r.origin} ${fieldLabel(r, 'code')}`}
          value={form.code}
          onChangeText={(v) => set('code', v)}
          keyboardType="number-pad"
          autoComplete="one-time-code"
          textContentType="oneTimeCode"
          importantForAutofill="yes"
          autoCapitalize="none"
          autoCorrect={false}
          editable={!off}
          onSubmitEditing={() => void send()}
        />
      ) : (
        <>
          {needsUsername(r) ? (
            <TextField
              label={fieldLabel(r, 'username')}
              accessibilityLabel={`${r.origin} ${fieldLabel(r, 'username')}`}
              value={form.username}
              onChangeText={(v) => set('username', v)}
              autoComplete="username"
              textContentType="username"
              importantForAutofill="yes"
              autoCapitalize="none"
              autoCorrect={false}
              editable={!off}
            />
          ) : null}
          <TextField
            label={fieldLabel(r, 'password')}
            accessibilityLabel={`${r.origin} ${fieldLabel(r, 'password')}`}
            value={form.password}
            onChangeText={(v) => set('password', v)}
            secureTextEntry
            autoComplete="current-password"
            textContentType="password"
            importantForAutofill="yes"
            autoCapitalize="none"
            autoCorrect={false}
            editable={!off}
            onSubmitEditing={() => void send()}
          />
          <View accessibilityRole="radiogroup" accessibilityLabel="저장 방식" style={{ gap: space.sm }}>
            {SAVE_OPTIONS.map((o) => {
              const on = form.save === o.value;
              return (
                <Pressable
                  key={o.value}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on, disabled: off }}
                  onPress={off ? undefined : () => set('save', o.value)}
                  style={({ pressed }) => ({
                    flexDirection: 'row',
                    gap: space.md,
                    minHeight: 44,
                    padding: space.md,
                    borderRadius: radius.control,
                    borderWidth: 1,
                    borderColor: on ? c.accent : c.line,
                    opacity: pressed ? 0.75 : 1,
                  })}
                >
                  <View
                    style={{
                      width: space.lg + space.xs,
                      height: space.lg + space.xs,
                      marginTop: space.xs / 2,
                      borderRadius: space.md,
                      borderWidth: 2,
                      borderColor: on ? c.accent : c.muted,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    {on ? <View style={{ width: space.sm + space.xs / 2, height: space.sm + space.xs / 2, borderRadius: space.sm, backgroundColor: c.accent }} /> : null}
                  </View>
                  <View style={{ flex: 1, gap: space.xs / 2 }}>
                    <Text style={[text.body, { color: c.ink }]}>{o.title}</Text>
                    <Text style={[text.small, { color: c.muted }]}>{o.hint}</Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
        </>
      )}
      <ErrorText message={error} />
      <View style={{ flexDirection: 'row', gap: space.sm }}>
        <View style={{ flex: 1 }}>
          <Button label="거절" variant="outline" accessibilityLabel={`${r.origin} 요청 거절`} loading={sending === 'deny'} disabled={off} onPress={() => void deny()} />
        </View>
        <View style={{ flex: 1 }}>
          <Button
            label="보내기"
            accessibilityLabel={`${r.origin}에 ${r.kind === 'code' ? '인증 코드' : '로그인 정보'} 보내기`}
            loading={sending === 'answer'}
            disabled={off}
            onPress={() => void send()}
          />
        </View>
      </View>
    </View>
  );
}

/** 보낸 뒤 결과: 넣는 중 → 성공·실패, 또는 거절·만료. 실패면 연속 실패 횟수와 멈춤을 알린다. */
function Outcome({ request: r, status }: { request: LoginEntry; status: LoginRequestStatus }) {
  const c = useTheme();
  if (status === 'answered')
    return (
      <View accessibilityRole="progressbar" style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
        <ActivityIndicator color={c.accent} />
        <Text style={[text.small, { color: c.ink, flex: 1 }]}>받은 값을 사이트에 넣는 중이에요. 넣은 값은 앱에 남기지 않아요.</Text>
      </View>
    );
  if (status === 'failed')
    return (
      <View style={{ gap: space.xs }}>
        <Text accessibilityRole="alert" style={[text.small, { color: c.danger, fontWeight: '600' }]}>
          {r.kind === 'code' ? '코드가 통하지 않았어요' : '로그인하지 못했어요'}
          {r.failures > 0 ? ` · 연속 실패 ${Math.min(r.failures, MAX_LOGIN_FAILURES)}/${MAX_LOGIN_FAILURES}` : ''}
        </Text>
        <Text style={[text.small, { color: c.muted }]}>
          {r.blocked
            ? `${MAX_LOGIN_FAILURES}번 연속 실패해서 이 사이트 로그인을 멈췄어요. 봇은 저장된 로그인을 지울 때까지 다시 넣지 않아요.`
            : '봇이 다시 물으면 값을 확인해 넣어 주세요.'}
        </Text>
      </View>
    );
  const done: Record<'succeeded' | 'denied' | 'expired', string> = {
    succeeded: r.kind === 'code' ? '인증 코드를 넣었어요' : '로그인했어요',
    denied: '거절했어요. 봇이 다른 방법을 찾아요',
    expired: '답이 없어 만료됐어요',
  };
  return (
    <Text style={[text.small, { color: status === 'succeeded' ? c.accent : c.muted }]}>
      {done[status as keyof typeof done]}
    </Text>
  );
}
