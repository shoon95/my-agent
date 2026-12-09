import { useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { FlatList, KeyboardAvoidingView, RefreshControl, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ApprovalCard } from '@/features/approvals/ApprovalCard';
import { type ApprovalRow, approvalRows, findFocus, type FocusWhat, parseFocusId } from '@/features/approvals/format';
import { useApprovalList } from '@/features/approvals/hooks';
import { HandoffCard } from '@/features/browser/HandoffCard';
import { useScreenHandoffs } from '@/features/browser/hooks';
import { useBotNames } from '@/features/chat/chat';
import { LoginCard } from '@/features/logins/LoginCard';
import { useScreenLogins } from '@/features/logins/hooks';
import { space, text, useTheme } from '@/shared/ui/theme';
import { LoadFailed, ScreenHeader, SectionTitle } from '@/shared/ui/ui';

/** 그려지지 않은 줄로 내려가기를 다시 해 보는 최대 횟수 */
const MAX_SCROLL_RETRIES = 3;

const FOCUS_NAME: Record<FocusWhat, string> = { approval: '승인', login: '로그인', handoff: '브라우저 도움' };

/**
 * 승인 화면: 봇 브라우저의 로그인 요청, 모든 봇의 기다리는 승인과 지난 요청. approvals?id=12로 열면 그 승인으로,
 * approvals?login=5로 열면 그 로그인 요청으로, approvals?handoff=3이면 그 브라우저 도움 요청으로 내려가 테두리로 표시한다
 * (알림을 눌러 들어올 때 쓴다).
 */
export default function Approvals() {
  const c = useTheme();
  const params = useLocalSearchParams<{ id?: string; login?: string; handoff?: string }>();
  const loginId = parseFocusId(params.login);
  const handoffId = parseFocusId(params.handoff);
  const focusWhat: FocusWhat = handoffId !== null ? 'handoff' : loginId !== null ? 'login' : 'approval';
  const focusId = handoffId ?? loginId ?? parseFocusId(params.id);
  const { pending, settled, loading, failed, loginsFailed, handoffsFailed, reload } = useApprovalList();
  const logins = useScreenLogins();
  const handoffs = useScreenHandoffs();
  const botName = useBotNames();
  const rows = useMemo(() => approvalRows(pending, settled, loading, logins, handoffs), [pending, settled, loading, logins, handoffs]);
  // 읽기에 실패했으면 목록이 비었을 수 있으니 "없어요"를 띄우지 않는다(실패 안내만 보인다). 로그인 요청은 그 목록 읽기도 성공해야 한다.
  // 찾는 종류의 목록을 못 읽었으면 "없어요" 대신 다시 불러오기를 보인다.
  const listFailed = (focusWhat === 'login' && loginsFailed) || (focusWhat === 'handoff' && handoffsFailed);
  const focus = findFocus(rows, focusId, !loading && !failed && !listFailed, focusWhat);
  const focusIndex = focus.kind === 'found' ? focus.index : -1;
  const list = useRef<FlatList<ApprovalRow>>(null);
  // 같은 요청으로는 한 번만 내려간다(목록이 바뀔 때마다 다시 끌어오지 않게). 승인과 로그인 요청은 번호가 따로라 종류를 함께 적는다.
  const scrolledTo = useRef<string | null>(null);

  // 그려지지 않은 줄로 가다 실패하면 다시 해 보는 횟수와 그 타이머. 화면을 떠나면 타이머를 지운다.
  const retries = useRef(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rowCount = useRef(rows.length);
  useEffect(() => {
    rowCount.current = rows.length;
  }, [rows.length]);
  useEffect(
    () => () => {
      if (retryTimer.current) clearTimeout(retryTimer.current);
    },
    [],
  );

  useEffect(() => {
    const target = `${focusWhat}:${focusId}`;
    if (focusIndex < 0 || scrolledTo.current === target) return;
    scrolledTo.current = target;
    retries.current = 0;
    list.current?.scrollToIndex({ index: focusIndex, viewPosition: 0.1, animated: true });
  }, [focusIndex, focusId, focusWhat]);

  const onScrollFailed = useCallback((info: { index: number; averageItemLength: number }) => {
    if (retries.current >= MAX_SCROLL_RETRIES) return;
    retries.current += 1;
    // 아직 그려지지 않은 줄이면 대략 위치로 먼저 가서 그리게 한 뒤 다시 맞춘다.
    list.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
    if (retryTimer.current) clearTimeout(retryTimer.current);
    retryTimer.current = setTimeout(() => {
      retryTimer.current = null;
      // 그사이 목록이 줄었으면 없는 줄로 가지 않는다.
      if (info.index >= rowCount.current) return;
      list.current?.scrollToIndex({ index: info.index, viewPosition: 0.1, animated: true });
    }, 100);
  }, []);

  const renderItem = useCallback(
    ({ item }: { item: ApprovalRow }) => {
      if (item.kind === 'header') return <SectionTitle title={item.title} />;
      if (item.kind === 'empty') return <Text style={[text.small, { color: c.muted }]}>{item.text}</Text>;
      if (item.kind === 'handoff')
        return (
          <View style={{ paddingBottom: space.md }}>
            <HandoffCard handoff={item.handoff} botName={botName(item.handoff.botId)} focused={focusWhat === 'handoff' && item.handoff.id === focusId} />
          </View>
        );
      if (item.kind === 'login')
        return (
          <View style={{ paddingBottom: space.md }}>
            <LoginCard
              request={item.request}
              botName={botName(item.request.botId)}
              focused={focusWhat === 'login' && item.request.id === focusId}
            />
          </View>
        );
      return (
        <View style={{ paddingBottom: space.md }}>
          <ApprovalCard approval={item.approval} botName={botName(item.approval.botId)} focused={focusWhat === 'approval' && item.approval.id === focusId} />
        </View>
      );
    },
    [c, botName, focusId, focusWhat],
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title="승인" />
      {/* 로그인 카드에 입력 칸이 있어 키보드를 피하고, 키보드가 열린 채로 버튼을 누를 수 있게 한다 */}
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <FlatList
          ref={list}
          keyboardShouldPersistTaps="handled"
          data={rows}
          keyExtractor={(r) => r.key}
          renderItem={renderItem}
          onScrollToIndexFailed={onScrollFailed}
          contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: space.xxl }}
          refreshControl={<RefreshControl refreshing={loading} onRefresh={reload} tintColor={c.accent} colors={[c.accent]} />}
          ListHeaderComponent={
            <View style={{ gap: space.sm }}>
              {failed ? <LoadFailed message="승인 요청을 불러오지 못했어요." onRetry={reload} /> : null}
              {!failed && loginsFailed ? <LoadFailed message="로그인 요청을 불러오지 못했어요." onRetry={reload} /> : null}
              {!failed && handoffsFailed ? <LoadFailed message="브라우저 도움 요청을 불러오지 못했어요." onRetry={reload} /> : null}
              {focus.kind === 'missing' ? (
                <Text accessibilityRole="alert" style={[text.small, { color: c.muted, paddingTop: space.lg }]}>
                  찾는 {FOCUS_NAME[focusWhat]} 요청이 {focusWhat === 'handoff' ? '기다리는 목록' : '최근 목록'}에 없어요. 이미 처리됐을 수 있어요.
                </Text>
              ) : null}
            </View>
          }
        />
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
