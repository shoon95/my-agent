import { memo } from 'react';
import { Text, View } from 'react-native';
import { timeLeft } from '@/features/approvals/format';
import { radius, space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText } from '@/shared/ui/ui';
import { useNow } from '@/shared/ui/useNow';
import type { Ask } from './api';
import { useAskAnswer } from './hooks';
import { chosenLabel, rememberText, shownAskStatus } from './state';

/**
 * 봇이 버튼 2~3개로 묻는 카드. 질문은 봇의 말임을 밝혀 보이고, 버튼을 한 번 누르면 그 답이 봇에게 간다.
 * 버튼에 기억할 문장이 있으면 버튼 바로 아래에 "고르면 기억해요"로 보인다(무엇에 동의하는지 보이게).
 */
export const AskCard = memo(function AskCard(props: { ask: Ask; botName: string }) {
  const { ask: a, botName } = props;
  const c = useTheme();
  const now = useNow(a.status === 'pending');
  const status = shownAskStatus(a, now);
  const { answer, sending, error } = useAskAnswer(a.id, a.botId);
  const label = status === 'pending' ? (timeLeft(a.expiresAt, now) ?? '만료됨') : status === 'answered' ? '답함' : '만료됨';
  const chosen = chosenLabel(a);

  return (
    <View
      accessibilityLabel={`${botName}의 질문, ${label}`}
      style={{ backgroundColor: c.surface, borderWidth: 1, borderColor: c.line, borderRadius: radius.card, padding: space.lg, gap: space.md }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: space.sm }}>
        <Text style={[text.small, { color: c.muted, flex: 1 }]}>{botName}의 질문</Text>
        <Text style={[text.small, { color: status === 'pending' ? c.accent : c.muted, fontWeight: '600' }]}>{label}</Text>
      </View>
      <View style={{ gap: space.xs, backgroundColor: c.bubbleBot, borderRadius: radius.control, padding: space.md }}>
        <Text style={[text.small, { color: c.muted }]}>봇이 쓴 질문 · {botName}</Text>
        <Text selectable style={[text.body, { color: c.ink }]}>
          {a.question}
        </Text>
      </View>
      {status === 'pending' ? (
        <View style={{ gap: space.sm }}>
          {a.options.map((o, i) => {
            const note = rememberText(o);
            return (
              <View key={o.label} style={{ gap: space.xs }}>
                <Button
                  label={o.label}
                  variant="outline"
                  accessibilityLabel={note ? `${o.label} 고르기, ${note}` : `${o.label} 고르기`}
                  loading={sending === i}
                  disabled={sending !== null}
                  onPress={() => void answer(i)}
                />
                {note ? <Text style={[text.small, { color: c.muted }]}>{note}</Text> : null}
              </View>
            );
          })}
        </View>
      ) : status === 'answered' ? (
        <Text style={[text.heading, { color: c.accent }]}>✓ {chosen ?? '답했어요'}</Text>
      ) : (
        <Text style={[text.small, { color: c.muted }]}>시간이 지나 답할 수 없어요</Text>
      )}
      <ErrorText message={error} />
    </View>
  );
});
