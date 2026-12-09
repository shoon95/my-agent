import { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, RefreshControl, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Toggle } from '@/features/routines/parts';
import { type LimitDraft, limitDraft, validateLimit } from '@/features/usage/form';
import { describeLimit, limitSource, memberSummary } from '@/features/usage/format';
import { type MemberLimit, useMemberLimits } from '@/features/usage/hooks';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText, LoadFailed, ScreenHeader, TextField } from '@/shared/ui/ui';

type Members = ReturnType<typeof useMemberLimits>;

/** 구성원 한도(관리자만): 구성원마다 오늘 쓴 금액·한도·남은 금액을 보고 하루 한도를 바꾼다. */
export default function LimitsScreen() {
  const c = useTheme();
  const m = useMemberLimits();
  const [editing, setEditing] = useState<number | null>(null);
  const open = (id: number | null) => {
    m.clearError();
    setEditing(id);
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title="구성원 한도" />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView
          contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: space.xxl }}
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={m.loading && !!m.limits} onRefresh={m.reload} tintColor={c.accent} colors={[c.accent]} />}
        >
          {m.failed ? (
            <LoadFailed message={m.limits ? '새로 불러오지 못했어요. 보이는 값은 예전 것일 수 있어요.' : '구성원 한도를 불러오지 못했어요. 관리자만 볼 수 있어요.'} onRetry={m.reload} />
          ) : null}
          {m.limits ? (
            <>
              <Text style={[text.small, { color: c.muted, paddingVertical: space.lg }]}>
                기본 한도는 {describeLimit(m.limits.defaultDailyUsd)}예요(서버 설정). 칸을 비우고 저장하면 그 구성원은 기본 한도로 돌아가요.
                한도를 다 쓰면 서버 시간대 자정까지 대화와 예약이 새로 시작하지 않아요.
              </Text>
              {m.limits.members.map((member) => (
                <MemberRow
                  key={member.user.id}
                  member={member}
                  defaultUsd={m.limits?.defaultDailyUsd ?? null}
                  editing={editing === member.user.id}
                  onEdit={() => open(member.user.id)}
                  onClose={() => open(null)}
                  m={m}
                />
              ))}
            </>
          ) : !m.failed ? (
            <ActivityIndicator color={c.accent} style={{ padding: space.xl }} />
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function MemberRow(props: { member: MemberLimit; defaultUsd: number | null; editing: boolean; onEdit: () => void; onClose: () => void; m: Members }) {
  const { member, editing, m } = props;
  const c = useTheme();
  const limit = describeLimit(member.dailyUsd);
  return (
    <View style={{ gap: space.sm, paddingVertical: space.md, borderBottomWidth: 1, borderBottomColor: c.line }}>
      <View
        accessible
        accessibilityLabel={`${member.user.name || member.user.email}, 하루 한도 ${limit}, ${limitSource(member)}, ${memberSummary(member)}${member.exceeded ? ', 오늘 다 씀' : ''}`}
        style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: space.md }}
      >
        <View style={{ flex: 1, gap: space.xs }}>
          <Text style={[text.heading, { color: c.ink }]} numberOfLines={1}>
            {member.user.name || member.user.email}
          </Text>
          <Text style={[text.small, { color: c.muted }]} numberOfLines={1}>
            {member.user.email}
          </Text>
          <Text style={[text.small, { color: member.exceeded ? c.danger : c.muted, fontVariant: ['tabular-nums'] }]}>
            {memberSummary(member)}
            {member.exceeded ? ' · 오늘 다 씀' : ''}
          </Text>
        </View>
        <View style={{ alignItems: 'flex-end', gap: space.xs }}>
          <Text style={[text.body, { color: c.ink, fontVariant: ['tabular-nums'] }]}>{limit}</Text>
          <Text style={[text.small, { color: c.muted }]}>{member.custom ? '따로 정함' : '기본값'}</Text>
        </View>
      </View>
      {editing ? (
        <LimitEditor member={member} defaultUsd={props.defaultUsd} onClose={props.onClose} m={m} />
      ) : (
        <View style={{ alignSelf: 'flex-start' }}>
          <Button label="바꾸기" variant="outline" onPress={props.onEdit} disabled={m.savingId !== null} accessibilityLabel={`${member.user.name || member.user.email} 한도 바꾸기`} />
        </View>
      )}
    </View>
  );
}

/** 한도 바꾸기: 금액(비우면 기본값) 또는 한도 없음. 칸 오류는 칸 아래, 서버 오류는 버튼 위에 보인다. */
function LimitEditor({ member, defaultUsd, onClose, m }: { member: MemberLimit; defaultUsd: number | null; onClose: () => void; m: Members }) {
  const c = useTheme();
  const [d, setD] = useState<LimitDraft>(() => limitDraft(member));
  const [fieldError, setFieldError] = useState<string | null>(null);
  const set = (patch: Partial<LimitDraft>) => {
    setD((x) => ({ ...x, ...patch }));
    setFieldError(null);
  };
  const saving = m.savingId === member.user.id;

  async function save() {
    const v = validateLimit(d);
    if (!v.ok) return setFieldError(v.error);
    if (await m.save(member.user.id, v.change)) onClose();
  }

  return (
    <View style={{ gap: space.md, paddingTop: space.sm }}>
      <TextField
        label="하루 한도 (달러, 0~10,000)"
        value={d.noLimit ? '' : d.amount}
        onChangeText={(amount) => set({ amount })}
        editable={!d.noLimit}
        placeholder={d.noLimit ? '한도 없음' : `비우면 기본값(${describeLimit(defaultUsd)})`}
        keyboardType="decimal-pad"
        error={fieldError}
        onSubmitEditing={save}
      />
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md, minHeight: 44 }}>
        <View style={{ flex: 1 }}>
          <Text style={[text.body, { color: c.ink }]}>한도 없음</Text>
          <Text style={[text.small, { color: c.muted }]}>이 구성원은 얼마든지 쓸 수 있어요.</Text>
        </View>
        <Toggle label="한도 없음" value={d.noLimit} onChange={(noLimit) => set({ noLimit })} />
      </View>
      <ErrorText message={m.error?.id === member.user.id ? m.error.message : null} />
      <View style={{ flexDirection: 'row', gap: space.sm }}>
        <View style={{ flex: 1 }}>
          <Button label="취소" variant="outline" onPress={onClose} disabled={saving} />
        </View>
        <View style={{ flex: 1 }}>
          <Button label="저장" onPress={save} loading={saving} />
        </View>
      </View>
    </View>
  );
}
