import { type ReactNode, memo } from 'react';
import { Pressable, Text, View } from 'react-native';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Button } from '@/shared/ui/ui';
import type { SkillSummary } from './api';

/** 스킬 한 줄: 이름과 언제 쓰는지(두 줄까지). 줄을 누르면 스킬 화면으로 간다. 오른쪽에는 켠 봇 수나 스위치를 둔다. */
export const SkillRow = memo(function SkillRow(props: {
  skill: SkillSummary;
  /** 줄을 눌렀을 때 읽어 줄 덧붙임(예: "봇 2개") */
  a11yExtra?: string;
  right: ReactNode;
  error?: string;
  onOpen: (id: number) => void;
}) {
  const c = useTheme();
  const s = props.skill;
  return (
    <View style={{ paddingVertical: space.md, gap: space.xs, borderBottomWidth: 1, borderBottomColor: c.line }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={[s.name, s.description, props.a11yExtra].filter(Boolean).join(', ')}
          onPress={() => props.onOpen(s.id)}
          style={({ pressed }) => ({ flex: 1, minHeight: 44, justifyContent: 'center', gap: space.xs, opacity: pressed ? 0.7 : 1 })}
        >
          <Text style={[text.body, { color: c.ink, fontWeight: '600' }]} numberOfLines={1}>
            {s.name}
          </Text>
          <Text style={[text.small, { color: c.muted }]} numberOfLines={2}>
            {s.description}
          </Text>
        </Pressable>
        {props.right}
      </View>
      {props.error ? <Text style={[text.small, { color: c.danger }]}>{props.error}</Text> : null}
    </View>
  );
});

/** 스킬이 하나도 없을 때: 대화로 저장하는 법과 직접 만들기 */
export function SkillsEmpty({ onCreate }: { onCreate: () => void }) {
  const c = useTheme();
  return (
    <View style={{ gap: space.md, paddingTop: space.xl }}>
      <Text style={[text.heading, { color: c.ink }]}>아직 스킬이 없어요</Text>
      <Text style={[text.body, { color: c.muted }]}>
        봇과 일을 해 본 뒤 “이 방법 저장해”라고 말하면, 봇이 방법을 단계로 정리해 저장해도 되는지 물어요. 승인하면 여기에 생기고 그 봇에게 켜져요.
      </Text>
      <Button label="직접 만들기" variant="outline" onPress={onCreate} />
    </View>
  );
}
