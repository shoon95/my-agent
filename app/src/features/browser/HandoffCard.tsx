import { memo } from 'react';
import { Text, View } from 'react-native';
import { timeLeft } from '@/features/approvals/format';
import { radius, space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText } from '@/shared/ui/ui';
import { useNow } from '@/shared/ui/useNow';
import type { Handoff } from './api';
import { openHandoff, useHandoffAction } from './hooks';
import { ENDED_TEXT, shownHandoffStatus } from './state';

/**
 * 봇이 넘지 못한 화면(사람 확인 등)을 사람에게 넘기는 요청 카드. 사이트를 가장 크게, 봇이 쓴 이유는 봇의 말임을 밝혀 보인다.
 * 기다림: 잡기·거절. 조작 중: 화면 열기·그만두기. 끝남: 결과 한 줄. 봇 대화와 승인 화면이 같이 쓴다.
 */
export const HandoffCard = memo(function HandoffCard(props: { handoff: Handoff; botName: string; focused?: boolean }) {
  const { handoff: h, botName, focused } = props;
  const c = useTheme();
  const now = useNow(h.status === 'pending');
  const status = shownHandoffStatus(h, now);
  const { start, deny, sending, error } = useHandoffAction(h.id);
  const off = sending !== null;
  const label = status === 'pending' ? (timeLeft(h.expiresAt, now) ?? '만료됨') : status === 'active' ? '조작 중' : '끝남';

  return (
    <View
      accessibilityLabel={`${botName}의 브라우저 도움 요청, ${h.site}, ${label}`}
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
        <Text style={[text.small, { color: c.muted, flex: 1 }]}>{botName}의 브라우저 도움 요청</Text>
        <Text style={[text.small, { color: status === 'pending' || status === 'active' ? c.accent : c.muted, fontWeight: '600' }]}>{label}</Text>
      </View>
      <View style={{ gap: space.xs }}>
        <Text selectable accessibilityLabel={`사이트 ${h.site}`} style={[text.title, { color: c.ink }]}>
          {h.site || '알 수 없는 사이트'}
        </Text>
        {h.title ? (
          <Text style={[text.small, { color: c.muted }]} numberOfLines={2}>
            페이지가 적은 제목: {h.title}
          </Text>
        ) : null}
      </View>
      {h.reason ? (
        <View style={{ gap: space.xs, backgroundColor: c.bubbleBot, borderRadius: radius.control, padding: space.md }}>
          <Text style={[text.small, { color: c.muted }]}>봇이 쓴 이유 · {botName}</Text>
          <Text style={[text.body, { color: c.ink }]}>{h.reason}</Text>
        </View>
      ) : null}
      {status === 'pending' ? (
        <Text style={[text.small, { color: c.muted }]}>잡으면 봇 브라우저 화면을 보며 직접 누르고 입력해요. 1분 동안 입력이 없으면 봇에게 돌아가요.</Text>
      ) : status === 'active' ? null : (
        <Text style={[text.small, { color: c.muted }]}>{ENDED_TEXT[status]}</Text>
      )}
      <ErrorText message={error} />
      {status === 'pending' || status === 'active' ? (
        <View style={{ flexDirection: 'row', gap: space.sm }}>
          <View style={{ flex: 1 }}>
            <Button label={status === 'active' ? '그만두기' : '거절'} variant="outline" accessibilityLabel={`${h.site} 도움 요청 거절`} loading={sending === 'deny'} disabled={off} onPress={() => void deny()} />
          </View>
          <View style={{ flex: 1 }}>
            {status === 'active' ? (
              <Button label="화면 열기" accessibilityLabel={`${h.site} 브라우저 화면 열기`} onPress={() => openHandoff(h.id)} />
            ) : (
              <Button label="잡기" accessibilityLabel={`${h.site} 브라우저 잡기`} loading={sending === 'start'} disabled={off} onPress={() => void start()} />
            )}
          </View>
        </View>
      ) : null}
    </View>
  );
});
