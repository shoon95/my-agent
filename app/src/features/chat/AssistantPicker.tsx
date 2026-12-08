import { Pressable, Text, View } from 'react-native';
import { Avatar, TextField } from '@/shared/ui/ui';
import { AVATAR_COLORS, radius, space, text, useTheme } from '@/shared/ui/theme';

/** 누르면 바로 들어가는 추천 이름. 원하는 이름을 직접 써도 된다. */
export const NAME_SUGGESTIONS = ['모모', '하루', '루미', '지니', '보리', '누리'] as const;

export const MAX_NAME = 20;

/** 비서 이름과 얼굴 색 고르기(온보딩과 설정에서 같이 쓴다) */
export function AssistantPicker(props: {
  name: string;
  color: string;
  onName: (name: string) => void;
  onColor: (color: string) => void;
}) {
  const c = useTheme();
  const shown = props.name.trim() || '비서';
  return (
    <View style={{ gap: space.xl }}>
      <View style={{ alignItems: 'center', gap: space.md }}>
        <Avatar name={shown} color={props.color} size={88} />
        <Text style={[text.heading, { color: c.ink }]}>{shown}</Text>
      </View>

      <View style={{ gap: space.sm }}>
        <TextField
          label="비서 이름(원하는 이름을 써도 돼요)"
          placeholder="예: 모모"
          value={props.name}
          onChangeText={props.onName}
          maxLength={MAX_NAME}
        />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
          {NAME_SUGGESTIONS.map((n) => {
            const on = props.name.trim() === n;
            return (
              <Pressable
                key={n}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                onPress={() => props.onName(n)}
                style={({ pressed }) => ({
                  minHeight: 44,
                  justifyContent: 'center',
                  paddingHorizontal: space.md,
                  borderRadius: radius.control,
                  borderWidth: 1,
                  borderColor: on ? c.accent : c.line,
                  backgroundColor: on ? c.accent : c.surface,
                  opacity: pressed ? 0.75 : 1,
                })}
              >
                <Text style={[text.small, { color: on ? c.onAccent : c.ink }]}>{n}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={{ gap: space.sm }}>
        <Text style={[text.small, { color: c.muted }]}>얼굴 색</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.md }}>
          {AVATAR_COLORS.map((col) => (
            <Pressable
              key={col}
              accessibilityRole="radio"
              accessibilityState={{ selected: col === props.color }}
              accessibilityLabel={`색 ${col}`}
              onPress={() => props.onColor(col)}
              style={{
                width: 48,
                height: 48,
                borderRadius: 24,
                backgroundColor: col,
                borderWidth: col === props.color ? 3 : 0,
                borderColor: c.ink,
              }}
            />
          ))}
        </View>
      </View>
    </View>
  );
}
