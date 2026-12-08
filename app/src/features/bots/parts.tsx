import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { ChoiceChip } from '@/features/routines/parts';
import { radius, space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText, TextField } from '@/shared/ui/ui';
import type { BotInput, BotOptions, ModelOption, ToolLevel, ToolOption } from './api';
import { type BotDraft, type BotErrors, type BotField, belowFloor, LEVEL_HINT, LEVEL_LABEL, LEVELS, LIMITS, levelOf, validateBot } from './form';

/**
 * 봇 만들기·고치기 폼: 이름, 역할, 설명, 지침, 모델, 도구별 단계. 처음 값은 initial이고 그 뒤로는 폼이 들고 있다.
 * 칸을 고치면 그 칸 오류와 서버 오류·안내를 지운다(onChange). 검사를 통과하면 onSubmit에 보낼 항목을 준다.
 */
export function BotForm(props: {
  initial: BotDraft;
  options: BotOptions;
  editing: boolean;
  submitLabel: string;
  saving: boolean;
  /** 서버가 돌려준 오류. field가 있으면 그 칸 아래에도 보인다. */
  error: { field: BotField | null; text: string } | null;
  /** 저장 버튼 아래 안내(저장했어요 등) */
  notice?: string | null;
  onChange: () => void;
  onSubmit: (input: BotInput) => void;
}) {
  const c = useTheme();
  const [d, setD] = useState(props.initial);
  const [errors, setErrors] = useState<BotErrors>({});

  const set = (patch: Partial<BotDraft>) => {
    setD((x) => ({ ...x, ...patch }));
    setErrors((e) => {
      const keys = Object.keys(patch) as BotField[];
      if (!keys.some((k) => k in e)) return e;
      const next = { ...e };
      for (const k of keys) delete next[k];
      return next;
    });
    props.onChange();
  };
  const setLevel = (name: string, level: ToolLevel) => set({ tools: { ...d.tools, [name]: level } });
  const fieldError = (f: BotField) => errors[f] ?? (props.error?.field === f ? props.error.text : null);

  function submit() {
    const v = validateBot(d, props.options, props.editing);
    setErrors(v.ok ? {} : v.errors);
    if (v.ok) props.onSubmit(v.input);
  }

  const hasFieldError = Object.keys(errors).length > 0 || !!props.error?.field;
  return (
    <View style={{ gap: space.lg }}>
      <TextField label={`이름 (${LIMITS.name}자까지)`} value={d.name} onChangeText={(name) => set({ name })} placeholder="일정 도우미" error={fieldError('name')} />
      <TextField label="역할 (짧게)" value={d.title} onChangeText={(title) => set({ title })} placeholder="일정·알림" error={fieldError('title')} />
      <TextField
        label="설명 (비서가 일을 맡길 때 봐요)"
        value={d.description}
        onChangeText={(description) => set({ description })}
        placeholder="어떤 일을 맡는지 한두 문장으로 적어요."
        multiline
        style={{ minHeight: 112, paddingTop: space.md, textAlignVertical: 'top' }}
        error={fieldError('description')}
      />
      <TextField
        label="지침 (어떻게 일할지)"
        value={d.systemPrompt}
        onChangeText={(systemPrompt) => set({ systemPrompt })}
        placeholder={props.editing ? '어떻게 일할지 적어요.' : '비우면 설명을 바탕으로 기본 지침을 써요.'}
        multiline
        style={{ minHeight: 160, paddingTop: space.md, textAlignVertical: 'top' }}
        error={fieldError('systemPrompt')}
      />
      <View style={{ gap: space.sm }}>
        <Text accessibilityRole="header" style={[text.heading, { color: c.ink }]}>
          모델
        </Text>
        {props.options.models.map((m) => (
          <ModelRow key={m.id} model={m} selected={d.model === m.id} onPress={() => set({ model: m.id })} />
        ))}
        {d.model && !props.options.models.some((m) => m.id === d.model) ? (
          <Text style={[text.small, { color: c.muted }]}>지금 모델: {d.model}. 바꾸려면 위에서 골라 주세요.</Text>
        ) : null}
        <ErrorText message={fieldError('model')} />
      </View>
      <View style={{ gap: space.md }}>
        <Text accessibilityRole="header" style={[text.heading, { color: c.ink }]}>
          도구
        </Text>
        <Text style={[text.small, { color: c.muted }]}>도구마다 봇이 얼마나 알아서 쓸지 정해요.</Text>
        {props.options.tools.map((o) => (
          <ToolRow key={o.name} tool={o} level={levelOf(d, o)} onChange={(l) => setLevel(o.name, l)} />
        ))}
        <ErrorText message={fieldError('tools')} />
      </View>
      {hasFieldError ? <ErrorText message="빨간 글씨로 표시한 칸을 고쳐 주세요." /> : null}
      <ErrorText message={props.error && !props.error.field ? props.error.text : null} />
      <Button label={props.submitLabel} onPress={submit} loading={props.saving} />
      {props.notice ? (
        <Text accessibilityRole="alert" style={[text.small, { color: c.accent, fontWeight: '600' }]}>
          {props.notice}
        </Text>
      ) : null}
    </View>
  );
}

/** 모델 하나: 이름과 설명. 고르면 테두리와 이름이 강조색이고 "고름"이 붙는다. */
function ModelRow({ model, selected, onPress }: { model: ModelOption; selected: boolean; onPress: () => void }) {
  const c = useTheme();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={model.summary ? `${model.label}, ${model.summary}` : model.label}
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
        <Text style={[text.body, { color: selected ? c.accent : c.ink, fontWeight: '600', flexShrink: 1 }]}>{model.label}</Text>
        {selected ? <Text style={[text.small, { color: c.accent, fontWeight: '600' }]}>고름</Text> : null}
      </View>
      {model.summary ? <Text style={[text.small, { color: c.muted }]}>{model.summary}</Text> : null}
    </Pressable>
  );
}

/** 도구 하나: 이름·설명, 단계 칩 네 개, 고른 단계의 뜻. floor보다 느슨한 단계는 흐리게 막고 까닭을 붙인다. */
function ToolRow({ tool, level, onChange }: { tool: ToolOption; level: ToolLevel; onChange: (l: ToolLevel) => void }) {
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
