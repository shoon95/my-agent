import { memo } from 'react';
import { Pressable, Switch, Text, View } from 'react-native';
import { radius, space, text, useTheme } from '@/shared/ui/theme';
import type { Routine } from './api';
import { describeSchedule, KIND_LABEL, nextText } from './format';

/** 켜기·끄기 스위치(토큰 색) */
export function Toggle({ value, onChange, disabled, label }: { value: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  const c = useTheme();
  return (
    <Switch accessibilityLabel={label} value={value} onValueChange={onChange} disabled={disabled} trackColor={{ false: c.line, true: c.accent }} thumbColor={c.surface} />
  );
}

/** 고르는 칩(일정 종류, 요일, 봇, 도구 단계). 고르면 강조색으로 채운다. disabled면 흐리게 보이고 눌리지 않는다. */
export function ChoiceChip(props: { label: string; selected: boolean; onPress: () => void; a11y?: string; disabled?: boolean }) {
  const { label, selected, onPress, a11y, disabled } = props;
  const c = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={a11y ?? label}
      accessibilityState={{ selected, disabled }}
      onPress={disabled ? undefined : onPress}
      style={({ pressed }) => ({
        minHeight: 44,
        minWidth: 44,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: space.md,
        borderRadius: radius.control,
        borderWidth: 1,
        borderColor: selected ? c.accent : c.line,
        backgroundColor: selected ? c.accent : c.surface,
        opacity: disabled ? 0.4 : pressed ? 0.7 : 1,
      })}
    >
      <Text style={[text.small, { color: selected ? c.onAccent : c.ink, fontWeight: '600' }]}>{label}</Text>
    </Pressable>
  );
}

/** "알아서 확인"처럼 종류를 구분하는 작은 표시 */
export function KindTag({ kind }: { kind: Routine['kind'] }) {
  const c = useTheme();
  return (
    <Text style={[text.small, { color: c.accent, fontWeight: '600', borderWidth: 1, borderColor: c.accent, borderRadius: radius.control, paddingHorizontal: space.sm }]}>
      {KIND_LABEL[kind]}
    </Text>
  );
}

/** 예약 한 줄: 이름·종류, 일정과 다음 때, 오른쪽 스위치. 줄을 누르면 자세히 보기로 간다. */
export const RoutineRow = memo(function RoutineRow(props: {
  routine: Routine;
  now: number;
  busy: boolean;
  error?: string;
  onOpen: (id: number) => void;
  onToggle: (id: number, on: boolean) => void;
}) {
  const c = useTheme();
  const r = props.routine;
  const when = `${describeSchedule(r.schedule, props.now)} · ${nextText(r, props.now)}`;
  return (
    <View style={{ paddingVertical: space.md, gap: space.xs, borderBottomWidth: 1, borderBottomColor: c.line }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${r.name}, ${KIND_LABEL[r.kind]}, ${when}`}
          onPress={() => props.onOpen(r.id)}
          style={({ pressed }) => ({ flex: 1, gap: space.xs, opacity: pressed ? 0.7 : 1 })}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
            <Text style={[text.body, { color: r.enabled ? c.ink : c.muted, flexShrink: 1 }]} numberOfLines={1}>
              {r.name}
            </Text>
            {r.kind === 'check' ? <KindTag kind={r.kind} /> : null}
          </View>
          <Text style={[text.small, { color: c.muted }]}>{when}</Text>
        </Pressable>
        <Toggle label={`${r.name} 켜기`} value={r.enabled} disabled={props.busy} onChange={(on) => props.onToggle(r.id, on)} />
      </View>
      {props.error ? <Text style={[text.small, { color: c.danger }]}>{props.error}</Text> : null}
    </View>
  );
});
