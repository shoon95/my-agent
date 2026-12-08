import { ActivityIndicator, Pressable, Text, TextInput, type TextInputProps, View } from 'react-native';
import { AVATAR_COLORS, radius, space, text, useTheme } from '@/theme';

export function Button(props: {
  label: string;
  onPress: () => void;
  variant?: 'fill' | 'outline';
  loading?: boolean;
  disabled?: boolean;
}) {
  const c = useTheme();
  const fill = (props.variant ?? 'fill') === 'fill';
  const off = props.disabled || props.loading;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: off, busy: props.loading }}
      onPress={off ? undefined : props.onPress}
      style={({ pressed }) => ({
        minHeight: 48,
        borderRadius: radius.control,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: space.lg,
        backgroundColor: fill ? c.accent : 'transparent',
        borderWidth: fill ? 0 : 1,
        borderColor: c.line,
        opacity: off ? 0.5 : pressed ? 0.75 : 1,
      })}
    >
      {props.loading ? (
        <ActivityIndicator color={fill ? c.onAccent : c.ink} />
      ) : (
        <Text style={[text.heading, { color: fill ? c.onAccent : c.ink }]}>{props.label}</Text>
      )}
    </Pressable>
  );
}

export function TextField({ label, error, style, ...rest }: TextInputProps & { label: string; error?: string | null }) {
  const c = useTheme();
  return (
    <View style={{ gap: space.xs }}>
      <Text style={[text.small, { color: c.muted }]}>{label}</Text>
      <TextInput
        placeholderTextColor={c.muted}
        style={[
          text.body,
          {
            minHeight: 48,
            borderRadius: radius.control,
            borderWidth: 1,
            borderColor: error ? c.danger : c.line,
            backgroundColor: c.surface,
            color: c.ink,
            paddingHorizontal: space.md,
          },
          style,
        ]}
        {...rest}
      />
      {error ? <Text style={[text.small, { color: c.danger }]}>{error}</Text> : null}
    </View>
  );
}

/** 봇 얼굴 색. 비서는 회원이 고른 색, 다른 봇은 id로 정한 색이다. */
export function botColor(botId: string, assistantColor: string | null): string {
  if (botId === 'assistant') return assistantColor ?? AVATAR_COLORS[0];
  let h = 0;
  for (const ch of botId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

/** 비서 얼굴: 이름 첫 글자와 고른 색의 원 */
export function Avatar({ name, color, size = 40 }: { name: string; color: string; size?: number }) {
  const c = useTheme();
  return (
    <View
      accessibilityLabel={`${name} 얼굴`}
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: color,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Text style={{ color: c.onAvatar, fontSize: size * 0.42, fontWeight: '700' }}>{name.trim().slice(0, 1) || '비'}</Text>
    </View>
  );
}

export function ErrorText({ message }: { message: string | null }) {
  const c = useTheme();
  if (!message) return null;
  return (
    <Text accessibilityRole="alert" style={[text.small, { color: c.danger }]}>
      {message}
    </Text>
  );
}
