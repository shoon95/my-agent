import { memo } from 'react';
import { Pressable, Text, View } from 'react-native';
import { radius, space, text, useTheme } from '@/shared/ui/theme';
import { Avatar } from '@/shared/ui/ui';
import type { RoomMessage } from './api';
import { type Member, mentionSpans } from './mention';

export type BotInfo = { id: string; name: string; title?: string; color: string };

/** 방 얼굴: 앞 두 멤버의 얼굴을 겹쳐 보인다(한 명이면 하나). */
function RoomFace({ members, size = 44 }: { members: BotInfo[]; size?: number }) {
  const c = useTheme();
  const [a, b] = members;
  if (!a || !b) return a ? <Avatar name={a.name} color={a.color} size={size} /> : <View style={{ width: size }} />;
  const small = Math.round(size * 0.68);
  return (
    <View style={{ width: size, height: size }}>
      <Avatar name={a.name} color={a.color} size={small} />
      <View style={{ position: 'absolute', right: 0, bottom: 0, borderRadius: small, borderWidth: 2, borderColor: c.bg }}>
        <Avatar name={b.name} color={b.color} size={small - 4} />
      </View>
    </View>
  );
}

/** 첫 화면의 방 한 줄: 얼굴, 이름과 멤버 요약, 마지막 메시지 */
export const RoomRow = memo(function RoomRow(props: { id: number; name: string; members: BotInfo[]; summary: string; preview: string; onOpen: (id: number) => void }) {
  const c = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`단톡방 ${props.name}, 멤버 ${props.summary}. ${props.preview}`}
      onPress={() => props.onOpen(props.id)}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.md, borderBottomWidth: 1, borderBottomColor: c.line, opacity: pressed ? 0.7 : 1 })}
    >
      <RoomFace members={props.members} />
      <View style={{ flex: 1, gap: space.xs }}>
        <Text numberOfLines={1}>
          <Text style={[text.heading, { color: c.ink }]}>{props.name}</Text>
          <Text style={[text.small, { color: c.muted }]}>{`  ${props.summary}`}</Text>
        </Text>
        <Text style={[text.small, { color: c.muted }]} numberOfLines={1}>
          {props.preview}
        </Text>
      </View>
    </Pressable>
  );
});

/** 봇 고르기 목록. 고른 봇에는 고른 순서 번호가 붙는다. 상한에 닿으면 안 고른 봇은 흐리게 보이고 눌리지 않는다. */
export function MemberPicker({ bots, selected, max, onToggle }: { bots: BotInfo[]; selected: string[]; max: number; onToggle: (id: string) => void }) {
  const c = useTheme();
  return bots.map((b) => {
    const order = selected.indexOf(b.id) + 1;
    const off = selected.length >= max && !order;
    return (
      <Pressable
        key={b.id}
        accessibilityRole="checkbox"
        accessibilityLabel={`${b.name}${b.title ? `, ${b.title}` : ''}`}
        accessibilityState={{ checked: order > 0, disabled: off }}
        onPress={off ? undefined : () => onToggle(b.id)}
        style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56, paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: c.line, opacity: off ? 0.4 : pressed ? 0.7 : 1 })}
      >
        <Avatar name={b.name} color={b.color} size={36} />
        <Text style={{ flex: 1 }} numberOfLines={2}>
          <Text style={[text.body, { color: c.ink }]}>{b.name}</Text>
          {b.title ? <Text style={[text.small, { color: c.muted }]}>{`\n${b.title}`}</Text> : null}
        </Text>
        <View style={{ width: 26, height: 26, borderRadius: 13, borderWidth: order ? 0 : 1, borderColor: c.line, backgroundColor: order ? c.accent : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
          {order ? <Text style={[text.small, { color: c.onAccent, fontWeight: '700' }]}>{order}</Text> : null}
        </View>
      </Pressable>
    );
  });
}

/**
 * 방 메시지 하나. 내 글은 오른쪽, 봇 글은 왼쪽(showHead면 얼굴·이름), 안내는 가운데 작은 글. 멘션(@이름)은 강조한다.
 * 답장 글이면 원문을 한 줄로 인용한다. 봇 글은 길게 누르거나 "답장"을 눌러 답장 대상으로 정한다.
 */
export const RoomBubble = memo(function RoomBubble(props: { message: RoomMessage; showHead: boolean; bot?: BotInfo; quote: string | null; members: Member[]; onReply: (m: RoomMessage) => void }) {
  const c = useTheme();
  const m = props.message;
  if (m.role === 'system') {
    return <Text style={[text.small, { color: c.muted, textAlign: 'center', alignSelf: 'center', maxWidth: '88%', paddingVertical: space.xs }]}>{m.text}</Text>;
  }
  const mine = m.role === 'user';
  const name = props.bot?.name ?? m.botId ?? '';
  const ink = mine ? c.onAccent : c.ink;
  const bubble = (
    <View style={{ maxWidth: '100%', backgroundColor: mine ? c.accent : c.bubbleBot, borderRadius: radius.bubble, paddingHorizontal: space.lg, paddingVertical: space.md - 2 }}>
      {props.quote ? (
        <Text numberOfLines={1} style={[text.small, { color: mine ? c.onAccent : c.muted, borderLeftWidth: 2, borderLeftColor: mine ? c.onAccent : c.line, paddingLeft: space.sm, marginBottom: space.xs }]}>
          {props.quote}
        </Text>
      ) : null}
      <Text selectable style={[text.body, { color: ink }]}>
        {mentionSpans(m.text, props.members).map((s, i) => (
          <Text key={i} style={s.mention ? { color: mine ? ink : c.accent, fontWeight: '600' } : undefined}>
            {s.text}
          </Text>
        ))}
      </Text>
    </View>
  );
  if (mine) return <View style={{ alignSelf: 'flex-end', maxWidth: '84%' }}>{bubble}</View>;
  return (
    <View style={{ flexDirection: 'row', gap: space.sm, alignSelf: 'flex-start', maxWidth: '88%' }}>
      <View style={{ width: 32 }}>{props.showHead && props.bot ? <Avatar name={name} color={props.bot.color} size={32} /> : null}</View>
      <View style={{ flexShrink: 1, gap: space.xs }}>
        {props.showHead ? <Text style={[text.small, { color: c.muted }]}>{name}</Text> : null}
        <Pressable accessibilityLabel={`${name}: ${m.text}`} accessibilityHint="길게 누르면 이 글에 답장해요" onLongPress={() => props.onReply(m)} style={{ alignSelf: 'flex-start', maxWidth: '100%' }}>
          {bubble}
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${name}에게 답장`}
          onPress={() => props.onReply(m)}
          hitSlop={8}
          style={({ pressed }) => ({ alignSelf: 'flex-start', minHeight: 28, justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}
        >
          <Text style={[text.small, { color: c.muted }]}>답장</Text>
        </Pressable>
      </View>
    </View>
  );
});
