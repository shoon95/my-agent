import { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Notice } from '@/features/bots/parts';
import { PLAIN } from '@/features/connections/parts';
import { checkToken, TOKEN_STEPS, tokenStatus } from '@/features/github/form';
import { useGithubToken } from '@/features/github/hooks';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText, LoadFailed, ScreenHeader, SectionTitle, TextField } from '@/shared/ui/ui';

/**
 * GitHub(connections/github): PR 정리 봇이 저장소를 읽을 때 쓰는 읽기 토큰을 넣고, 바꾸고, 지운다.
 * 넣은 값은 다시 보이지 않고, 서버가 주는 상태(넣었는지, 끝 4자)만 보인다.
 */
export default function GithubScreen() {
  const c = useTheme();
  const g = useGithubToken();
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title="GitHub" />
      {g.info ? (
        <Body g={g} />
      ) : g.failed ? (
        <View style={{ paddingHorizontal: space.lg }}>
          <LoadFailed message="GitHub 설정을 불러오지 못했어요." onRetry={g.reload} />
        </View>
      ) : (
        <ActivityIndicator color={c.accent} style={{ padding: space.xl }} />
      )}
    </SafeAreaView>
  );
}

function Body({ g }: { g: ReturnType<typeof useGithubToken> }) {
  const c = useTheme();
  const info = g.info as NonNullable<typeof g.info>;
  const [value, setValue] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // 저장 오류 중 입력 칸 오류는 칸 아래에 보인다. 지우기에는 입력 칸이 없어 모두 여기에 보인다.
  const errorAt = (at: 'save' | 'remove') => (g.error?.at === at && (at === 'remove' || !g.error.field) ? g.error.text : null);
  const small = [text.small, { color: c.muted }];

  async function save() {
    if (value === null) return;
    const bad = checkToken(value);
    setFieldError(bad);
    if (bad) return;
    if (await g.save(value)) (setValue(null), setNotice('토큰을 저장했어요. 값은 다시 보이지 않아요.'));
  }

  async function remove() {
    if (await g.remove()) (setConfirming(false), setNotice('토큰을 지웠어요. 이제 공개 저장소만 읽어요.'));
  }

  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} keyboardShouldPersistTaps="handled">
        {g.failed ? <LoadFailed message="새로 불러오지 못했어요. 보이는 내용은 예전 것일 수 있어요." onRetry={g.reload} /> : null}
        <Text style={[text.body, { color: c.ink }]}>
          PR 정리 봇이 프로젝트에 등록한 GitHub 저장소의 PR·리뷰·CI를 읽을 때 쓰는 토큰이에요. 읽기만 하고, 댓글이나 merge 같은 쓰는 일은 하지 않아요.
        </Text>
        <Text style={small}>공개 저장소는 토큰 없이도 읽어요. 비공개 저장소를 읽거나 내 PR과 남의 PR을 나누려면 토큰을 넣어 주세요.</Text>

        <SectionTitle title="읽기 토큰" />
        <Text style={[text.body, { color: c.ink }]}>{tokenStatus(info)}</Text>
        <Notice message={notice} />
        {value !== null ? (
          <>
            <TextField
              label={info.token.set ? '새 토큰' : '토큰'}
              value={value}
              onChangeText={(v) => (setValue(v), setFieldError(null), g.clearError())}
              placeholder="github_pat_로 시작하는 값"
              secureTextEntry
              {...PLAIN}
              error={fieldError ?? (g.error?.at === 'save' && g.error.field ? g.error.text : null)}
            />
            <ErrorText message={errorAt('save')} />
            <Button label="토큰 저장" onPress={save} loading={g.busy === 'save'} />
            <Button label="그만두기" variant="outline" onPress={() => (setValue(null), setFieldError(null), g.clearError())} />
          </>
        ) : (
          <Button
            label={info.token.set ? '토큰 바꾸기' : '토큰 넣기'}
            variant={info.token.set ? 'outline' : 'fill'}
            onPress={() => (setValue(''), setNotice(null), setConfirming(false), g.clearError())}
          />
        )}

        <SectionTitle title="토큰 만드는 법" />
        <Text style={small}>읽기 권한만 있는 fine-grained 토큰을 넣어 주세요. 쓰기 권한이 있는 토큰은 넣지 않아요.</Text>
        {TOKEN_STEPS.map((s, i) => (
          <View key={s} style={{ flexDirection: 'row', gap: space.sm }}>
            <Text style={[text.small, { color: c.muted }]}>{`${i + 1}.`}</Text>
            <Text style={[text.small, { color: c.ink, flex: 1 }]}>{s}</Text>
          </View>
        ))}

        {info.token.set && value === null ? (
          <View style={{ paddingTop: space.xl, gap: space.sm }}>
            {confirming ? (
              <>
                <Text style={[text.small, { color: c.ink }]}>토큰을 지울까요? PR 정리 봇은 공개 저장소만 읽게 돼요. 다시 쓰려면 토큰을 새로 넣어야 해요.</Text>
                <Button label="토큰 지우기" variant="danger" onPress={() => void remove()} loading={g.busy === 'remove'} />
                <ErrorText message={errorAt('remove')} />
                <Button label="그만두기" variant="outline" onPress={() => setConfirming(false)} />
              </>
            ) : (
              <Button label="토큰 지우기" variant="outline" onPress={() => (setConfirming(true), setNotice(null))} />
            )}
          </View>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
