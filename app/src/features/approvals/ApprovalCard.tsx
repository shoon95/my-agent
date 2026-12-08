import { memo } from 'react';
import { Text, View } from 'react-native';
import { formatWhen } from '@/shared/format';
import { radius, space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText, MoreText } from '@/shared/ui/ui';
import { useNow } from '@/shared/ui/useNow';
import { inputLines, STATUS_LABEL, timeLeft, toolLabel } from './format';
import { useDecide } from './hooks';
import { type ApprovalEntry, shownStatus } from './state';

const SETTLED = { approved: '승인했어요', denied: '거절했어요. 봇이 다른 방법을 찾아요', expired: '답이 없어 만료됐어요' };

/**
 * 승인 카드: 봇이 하려는 일, 이유, 입력값 그대로, 남은 시간, 승인·거절 버튼.
 * 정해지면 버튼 대신 승인함·거절함·만료됨과 그 시각을 보인다. 봇 대화와 승인 화면이 같이 쓴다.
 */
export const ApprovalCard = memo(function ApprovalCard(props: { approval: ApprovalEntry; botName: string; focused?: boolean }) {
  const { approval: a, botName, focused } = props;
  const c = useTheme();
  const now = useNow(a.status === 'pending');
  const status = shownStatus(a, now);
  const { decide, sending, error } = useDecide(a.id);
  const tool = toolLabel(a.tool);
  const lines = inputLines(a.input);

  return (
    <View
      accessibilityLabel={`${botName}의 승인 요청, ${tool}, ${STATUS_LABEL[status]}`}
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
        <Text style={[text.heading, { color: c.ink, flex: 1 }]}>{tool}</Text>
        <Text style={[text.small, { color: status === 'pending' ? c.accent : c.muted, fontWeight: '600' }]}>
          {status === 'pending' ? (timeLeft(a.expiresAt, now) ?? STATUS_LABEL.expired) : STATUS_LABEL[status]}
        </Text>
      </View>
      <View style={{ gap: space.xs }}>
        <Text style={[text.small, { color: c.muted }]}>
          {botName}의 요청 · {formatWhen(a.createdAt, now)}
        </Text>
        <Text style={[text.body, { color: c.ink }]}>{a.reason}</Text>
      </View>

      <View style={{ backgroundColor: c.bg, borderRadius: radius.control, padding: space.md, gap: space.sm }}>
        {lines.length ? (
          lines.map((l) => (
            <View key={l.key || l.label} style={{ gap: space.xs / 2 }}>
              <Text style={[text.small, { color: c.muted }]}>{l.label}</Text>
              <MoreText value={l.value} mono={l.value.includes('\n')} />
            </View>
          ))
        ) : (
          <Text style={[text.small, { color: c.muted }]}>입력 없음</Text>
        )}
      </View>

      {status === 'pending' ? (
        <View style={{ gap: space.sm }}>
          <ErrorText message={error} />
          <View style={{ flexDirection: 'row', gap: space.sm }}>
            {(['deny', 'approve'] as const).map((d) => (
              <View key={d} style={{ flex: 1 }}>
                <Button
                  label={d === 'approve' ? '승인' : '거절'}
                  variant={d === 'approve' ? 'fill' : 'outline'}
                  accessibilityLabel={`${tool} ${d === 'approve' ? '승인' : '거절'}`}
                  loading={sending === d}
                  disabled={sending !== null}
                  onPress={() => void decide(d)}
                />
              </View>
            ))}
          </View>
        </View>
      ) : (
        <Text style={[text.small, { color: status === 'approved' ? c.accent : c.muted }]}>
          {SETTLED[status]}
          {a.decidedAt ? ` · ${formatWhen(a.decidedAt, now)}` : ''}
        </Text>
      )}
    </View>
  );
});
