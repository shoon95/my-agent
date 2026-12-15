import { router } from 'expo-router';
import { useCallback, useState } from 'react';
import { RefreshControl, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { deviceRows } from '@/features/account/format';
import { useAccount } from '@/features/account/hooks';
import { HubRow } from '@/features/bots/parts';
import { describeQuiet } from '@/features/settings/form';
import { useSettings } from '@/features/settings/hooks';
import { formatWhen } from '@/shared/format';
import { radius, space, text, useTheme } from '@/shared/ui/theme';
import { Button, LoadFailed, ScreenHeader, SectionTitle } from '@/shared/ui/ui';
import { useNow } from '@/shared/ui/useNow';

/** 설정 화면: 내 정보, 알림(방해 금지 시간), 로그인한 기기(이 기기가 맨 위), 이 기기 로그아웃 */
export default function AccountScreen() {
  const c = useTheme();
  const a = useAccount();
  const s = useSettings();
  // 당겨서 새로고침·다시 불러오기는 계정 정보와 방해 금지 시간을 함께 다시 읽는다.
  const reload = useCallback(() => {
    a.reload();
    s.reload();
  }, [a.reload, s.reload]);
  const now = useNow(true, 60_000);
  const [confirming, setConfirming] = useState(false);
  const devices = a.sessions ? deviceRows(a.sessions, now) : null;
  const facts = a.user
    ? [
        { label: '이름', value: a.user.name },
        { label: '이메일', value: a.user.email },
        a.user.createdAt !== null ? { label: '가입', value: formatWhen(a.user.createdAt, now) } : null,
      ].filter((f): f is { label: string; value: string } => !!f)
    : [];

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title="설정" />
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: space.xxl }}
        refreshControl={<RefreshControl refreshing={a.loading} onRefresh={reload} tintColor={c.accent} colors={[c.accent]} />}
      >
        {a.failed ? (
          <LoadFailed message={a.sessions ? '새로 불러오지 못했어요. 보이는 내용은 예전 것일 수 있어요.' : '계정 정보를 불러오지 못했어요.'} onRetry={a.reload} />
        ) : null}
        <SectionTitle title="내 정보" />
        {facts.map((f) => (
          <View
            key={f.label}
            accessible
            accessibilityLabel={`${f.label} ${f.value}`}
            style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 44, paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: c.line }}
          >
            <Text style={[text.small, { color: c.muted, minWidth: 56 }]}>{f.label}</Text>
            <Text selectable style={[text.body, { color: c.ink, flex: 1 }]}>
              {f.value}
            </Text>
          </View>
        ))}
        <SectionTitle title="알림" />
        <HubRow
          label="방해 금지 시간"
          value={
            s.settings
              ? `${s.failed ? '새로 불러오지 못했어요 · ' : ''}${describeQuiet(s.settings)}`
              : s.failed
                ? '불러오지 못했어요'
                : ''
          }
          onPress={() => router.push('/settings')}
        />
        <SectionTitle title="로그인한 기기" count={devices?.length} />
        {devices?.map((d) => (
          <View
            key={d.key}
            accessible
            accessibilityLabel={`${d.name}${d.current ? ', 이 기기' : ''}, ${d.detail}`}
            style={{ gap: space.xs, minHeight: 44, paddingVertical: space.md, borderBottomWidth: 1, borderBottomColor: c.line }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
              <Text style={[text.body, { color: c.ink, flexShrink: 1 }]} numberOfLines={1}>
                {d.name}
              </Text>
              {d.current ? (
                <View style={{ borderWidth: 1, borderColor: c.accent, borderRadius: radius.control, paddingHorizontal: space.sm }}>
                  <Text style={[text.small, { color: c.accent, fontWeight: '600' }]}>이 기기</Text>
                </View>
              ) : null}
            </View>
            <Text style={[text.small, { color: c.muted }]}>{d.detail}</Text>
          </View>
        ))}
        <View style={{ paddingTop: space.xl, gap: space.sm }}>
          {confirming ? (
            <>
              <Text style={[text.small, { color: c.ink }]}>이 기기에서 로그아웃할까요? 이 기기로 오던 알림도 멈춰요. 다른 기기는 그대로예요.</Text>
              <Button label="로그아웃" onPress={a.logout} loading={a.signingOut} />
              <Button label="그만두기" variant="outline" onPress={() => setConfirming(false)} disabled={a.signingOut} />
            </>
          ) : (
            <Button label="이 기기에서 로그아웃" variant="outline" onPress={() => setConfirming(true)} />
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
