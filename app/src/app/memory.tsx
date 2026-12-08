import { useCallback, useState } from 'react';
import { FlatList, Pressable, RefreshControl, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { categoryLabel, memoryWhen } from '@/features/memory/format';
import { type Memory, useMemories } from '@/features/memory/hooks';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText, LoadFailed, ScreenHeader } from '@/shared/ui/ui';
import { useNow } from '@/shared/ui/useNow';

/** 기억 화면: 비서가 대화에서 알게 된 나에 대한 사실. 최근 것부터 보이고 하나씩 지울 수 있다. */
export default function MemoryScreen() {
  const c = useTheme();
  const m = useMemories();
  const now = useNow(true, 60_000);
  /** 지울지 묻고 있는 기억 */
  const [confirming, setConfirming] = useState<number | null>(null);
  const { remove } = m;

  const confirmRemove = useCallback(
    async (id: number) => {
      // 지운 기억의 확인이 아직 열려 있을 때만 닫는다.
      if (await remove(id)) setConfirming((cur) => (cur === id ? null : cur));
    },
    [remove],
  );

  const renderItem = useCallback(
    ({ item }: { item: Memory }) => (
      <MemoryRow
        memory={item}
        when={memoryWhen(item, now)}
        confirming={confirming === item.id}
        removing={m.removing === item.id}
        busy={m.removing !== null}
        error={m.errors[item.id] ?? null}
        onAsk={setConfirming}
        onRemove={confirmRemove}
      />
    ),
    [now, confirming, m.removing, m.errors, confirmRemove],
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title="기억" />
      <FlatList
        data={m.memories ?? []}
        keyExtractor={(x) => String(x.id)}
        renderItem={renderItem}
        contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: space.xxl }}
        refreshControl={<RefreshControl refreshing={m.loading} onRefresh={m.reload} tintColor={c.accent} colors={[c.accent]} />}
        ListHeaderComponent={
          <View style={{ paddingTop: space.lg, paddingBottom: space.sm }}>
            {m.failed ? (
              <LoadFailed message={m.memories ? '새로 불러오지 못했어요. 보이는 목록은 예전 것일 수 있어요.' : '기억을 불러오지 못했어요.'} onRetry={m.reload} />
            ) : null}
            {m.memories?.length ? (
              <Text style={[text.small, { color: c.muted }]}>비서가 대화에서 알게 된 나에 대한 사실이에요. 지우면 비서가 더는 참고하지 않아요.</Text>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          m.memories && !m.failed ? (
            <View style={{ gap: space.sm, paddingTop: space.xl }}>
              <Text style={[text.heading, { color: c.ink }]}>아직 기억한 것이 없어요</Text>
              <Text style={[text.body, { color: c.muted }]}>
                비서와 대화하면 하는 일, 취향, 일정 습관, 진행 중인 일, 주변 사람처럼 오래 쓸 사실을 여기에 모아 둬요. 비서는 다음
                대화부터 이걸 참고해요.
              </Text>
            </View>
          ) : undefined
        }
      />
    </SafeAreaView>
  );
}

function MemoryRow(props: {
  memory: Memory;
  when: string;
  confirming: boolean;
  removing: boolean;
  /** 어느 기억이든 지우는 중이면 다른 확인을 열지 못한다. */
  busy: boolean;
  error: string | null;
  onAsk: (id: number | null) => void;
  onRemove: (id: number) => void;
}) {
  const c = useTheme();
  const { memory } = props;
  return (
    <View style={{ gap: space.xs, paddingVertical: space.md, borderBottomWidth: 1, borderBottomColor: c.line }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
        <Text style={[text.small, { color: c.muted, flex: 1 }]} numberOfLines={1}>
          <Text style={{ color: c.ink, fontWeight: '600' }}>{categoryLabel(memory.category)}</Text>
          {`  ${props.when}`}
        </Text>
        {props.confirming ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`기억 지우기: ${memory.content}`}
            accessibilityState={{ disabled: props.busy }}
            disabled={props.busy}
            onPress={() => props.onAsk(memory.id)}
            hitSlop={8}
            style={({ pressed }) => ({ minHeight: 44, minWidth: 44, alignItems: 'flex-end', justifyContent: 'center', opacity: props.busy ? 0.4 : pressed ? 0.6 : 1 })}
          >
            <Text style={[text.small, { color: c.muted }]}>지우기</Text>
          </Pressable>
        )}
      </View>
      <Text selectable style={[text.body, { color: c.ink }]}>
        {memory.content}
      </Text>
      {props.confirming ? (
        <View style={{ gap: space.sm, paddingTop: space.sm }}>
          <Text style={[text.small, { color: c.ink }]}>이 기억을 지울까요? 비서가 더는 참고하지 않고 되돌릴 수 없어요.</Text>
          <Button label="지우기" variant="danger" accessibilityLabel={`기억 지우기 확인: ${memory.content}`} onPress={() => props.onRemove(memory.id)} loading={props.removing} />
          <ErrorText message={props.error} />
          <Button label="그만두기" variant="outline" onPress={() => props.onAsk(null)} disabled={props.removing} />
        </View>
      ) : null}
    </View>
  );
}
