import type { ReactNode } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ChoiceChip } from '@/features/routines/parts';
import { radius, space, text, useTheme } from '@/shared/ui/theme';
import { LoadFailed, ScreenHeader } from '@/shared/ui/ui';
import type { Bot, BotOptions, ToolLevel, ToolOption } from './api';
import { belowFloor, LEVEL_HINT, LEVEL_LABEL, LEVELS } from './form';

/**
 * 봇 화면 틀: 머리, 읽는 중·실패·없는 봇 표시, 키보드를 피하는 스크롤.
 * 봇과 고를 수 있는 도구·모델을 읽으면 children을 그린다.
 */
export function BotScreen(props: {
  title: (bot: Bot | null) => string;
  b: { bot: Bot | null; options: BotOptions | null; failed: boolean; missing: boolean; reload: () => void };
  children: (bot: Bot, options: BotOptions) => ReactNode;
}) {
  const c = useTheme();
  const { bot, options, failed, missing, reload } = props.b;
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title={props.title(bot)} />
      {bot && options ? (
        <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
          <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.lg, paddingBottom: space.xxl }} keyboardShouldPersistTaps="handled">
            {/* 다시 읽기가 실패해도 예전 값은 남으니, 위에 예전 값일 수 있다고 알리고 다시 불러오게 한다. */}
            {failed ? <LoadFailed message="새로 불러오지 못했어요. 보이는 내용은 예전 것일 수 있어요." onRetry={reload} /> : null}
            {props.children(bot, options)}
          </ScrollView>
        </KeyboardAvoidingView>
      ) : failed ? (
        <View style={{ paddingHorizontal: space.lg }}>
          <LoadFailed message="봇 정보를 불러오지 못했어요." onRetry={reload} />
        </View>
      ) : missing ? (
        <Text style={[text.body, { color: c.muted, padding: space.lg }]}>없는 봇이에요. 이미 지워졌을 수 있어요.</Text>
      ) : (
        <ActivityIndicator color={c.accent} style={{ padding: space.xl }} />
      )}
    </SafeAreaView>
  );
}

/** 강조색 안내 한 줄(저장했어요, 바뀐 것이 없어요 등) */
export function Notice({ message }: { message: string | null }) {
  const c = useTheme();
  if (!message) return null;
  return (
    <Text accessibilityRole="alert" style={[text.small, { color: c.accent, fontWeight: '600' }]}>
      {message}
    </Text>
  );
}

/** 허브의 한 줄: 왼쪽 이름, 오른쪽 요약과 꺾쇠. 아래 구분선으로 나눈다. */
export function HubRow({ label, value, onPress }: { label: string; value: string; onPress: () => void }) {
  const c = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}, ${value}`}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 52,
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.md,
        borderBottomWidth: 1,
        borderBottomColor: c.line,
        opacity: pressed ? 0.6 : 1,
      })}
    >
      <Text style={[text.body, { color: c.ink }]}>{label}</Text>
      <Text numberOfLines={1} style={[text.small, { color: c.muted, flex: 1, textAlign: 'right' }]}>
        {value}
      </Text>
      <Text style={[text.heading, { color: c.muted }]}>›</Text>
    </Pressable>
  );
}

/** 여럿 가운데 하나 고르기: 이름과 설명. 고르면 테두리와 이름이 강조색이고 "고름"이 붙는다. */
export function OptionRow({ label, summary, selected, onPress }: { label: string; summary?: string; selected: boolean; onPress: () => void }) {
  const c = useTheme();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={summary ? `${label}, ${summary}` : label}
      accessibilityState={{ checked: selected }}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 44,
        gap: space.xs,
        padding: space.md,
        borderRadius: radius.card,
        borderWidth: 1,
        borderColor: selected ? c.accent : c.line,
        backgroundColor: c.surface,
        opacity: pressed ? 0.7 : 1,
      })}
    >
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: space.sm }}>
        <Text style={[text.body, { color: selected ? c.accent : c.ink, fontWeight: '600', flexShrink: 1 }]}>{label}</Text>
        {selected ? <Text style={[text.small, { color: c.accent, fontWeight: '600' }]}>고름</Text> : null}
      </View>
      {summary ? <Text style={[text.small, { color: c.muted }]}>{summary}</Text> : null}
    </Pressable>
  );
}

/** 도구 하나: 이름·설명, 단계 칩 네 개, 고른 단계의 뜻. floor보다 느슨한 단계는 흐리게 막고 까닭을 붙인다. */
export function ToolRow({ tool, level, onChange }: { tool: ToolOption; level: ToolLevel; onChange: (l: ToolLevel) => void }) {
  const c = useTheme();
  const floorNote = tool.floor !== 'always' ? ` 안전을 위해 '${LEVEL_LABEL[tool.floor]}'보다 느슨하게 둘 수 없어요.` : '';
  return (
    <View style={{ gap: space.xs, paddingBottom: space.md, borderBottomWidth: 1, borderBottomColor: c.line }}>
      <Text style={[text.body, { color: c.ink, fontWeight: '600' }]}>{tool.label}</Text>
      {tool.summary ? <Text style={[text.small, { color: c.muted }]}>{tool.summary}</Text> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, paddingTop: space.xs }}>
        {LEVELS.map((l) => {
          const blocked = belowFloor(l, tool.floor);
          return (
            <ChoiceChip
              key={l}
              label={LEVEL_LABEL[l]}
              a11y={`${tool.label} ${LEVEL_LABEL[l]}${blocked ? ', 고를 수 없음' : ''}`}
              selected={level === l}
              disabled={blocked}
              onPress={() => onChange(l)}
            />
          );
        })}
      </View>
      <Text style={[text.small, { color: c.muted }]}>
        {LEVEL_HINT[level]}
        {floorNote}
      </Text>
    </View>
  );
}
