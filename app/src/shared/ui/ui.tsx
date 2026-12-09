import { type Href, router } from 'expo-router';
import { type ReactNode, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, Text, TextInput, type TextInputProps, View } from 'react-native';
import { isLong } from '../format.ts';
import { AVATAR_COLORS, radius, space, text, useTheme } from './theme';

export function Button(props: {
  label: string;
  onPress: () => void;
  /** danger: 지우기처럼 되돌릴 수 없는 일을 마지막으로 확인하는 버튼 */
  variant?: 'fill' | 'outline' | 'danger';
  loading?: boolean;
  disabled?: boolean;
  /** 글자만으로 무엇을 하는지 모호할 때(예: 여러 카드의 "승인") 읽어 줄 말 */
  accessibilityLabel?: string;
}) {
  const c = useTheme();
  const variant = props.variant ?? 'fill';
  const fill = variant !== 'outline';
  const off = props.disabled || props.loading;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel}
      accessibilityState={{ disabled: off, busy: props.loading }}
      onPress={off ? undefined : props.onPress}
      style={({ pressed }) => ({
        minHeight: 48,
        borderRadius: radius.control,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: space.lg,
        backgroundColor: variant === 'danger' ? c.danger : fill ? c.accent : 'transparent',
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

/** 앞 화면으로 돌아간다. 알림·주소로 바로 열어 앞 화면이 없으면 fallback으로 간다. */
export function goBack(fallback: Href = '/') {
  if (router.canGoBack()) router.back();
  else router.replace(fallback);
}

/**
 * 목록 화면 위쪽 줄: 뒤로 가기와 제목(subtitle은 제목 아래 작은 글). onBack을 주면 뒤로 대신 그것을 부른다(화면 안 단계 되돌리기).
 * right는 오른쪽 끝에 두는 버튼(예: 설정)이다.
 */
export function ScreenHeader({ title, subtitle, onBack, right }: { title: string; subtitle?: { text: string; accent?: boolean }; onBack?: () => void; right?: ReactNode }) {
  const c = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.xs, padding: space.sm, borderBottomWidth: 1, borderBottomColor: c.line }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="뒤로"
        onPress={onBack ?? (() => goBack())}
        hitSlop={8}
        style={({ pressed }) => ({ minHeight: 44, minWidth: 44, justifyContent: 'center', paddingHorizontal: space.sm, opacity: pressed ? 0.6 : 1 })}
      >
        <Text style={[text.small, { color: c.muted }]}>뒤로</Text>
      </Pressable>
      <View style={{ flex: 1 }}>
        <Text accessibilityRole="header" style={[text.heading, { color: c.ink }]} numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? <Text accessibilityLiveRegion="polite" style={[text.small, { color: subtitle.accent ? c.accent : c.muted }]} numberOfLines={1}>{subtitle.text}</Text> : null}
      </View>
      {right}
    </View>
  );
}

/** 읽기에 실패했을 때 이유와 다시 불러오기 버튼 */
export function LoadFailed({ message, onRetry }: { message: string; onRetry: () => void }) {
  const c = useTheme();
  return (
    <View style={{ gap: space.md, paddingVertical: space.xl, alignItems: 'flex-start' }}>
      <Text style={[text.body, { color: c.muted }]}>{message}</Text>
      <Button label="다시 불러오기" variant="outline" onPress={onRetry} />
    </View>
  );
}

const MONO = Platform.select({ ios: 'Menlo', default: 'monospace' });

/** 긴 글은 세 줄로 접고 "더 보기"로 편다. mono면 고정폭 글꼴(파일 내용, JSON)로 보인다. */
export function MoreText({ value, mono, color }: { value: string; mono?: boolean; color?: string }) {
  const c = useTheme();
  const [open, setOpen] = useState(false);
  const long = isLong(value);
  return (
    <View style={{ gap: space.xs }}>
      <Text
        selectable
        numberOfLines={long && !open ? 3 : undefined}
        style={[text.small, { color: color ?? c.ink, fontFamily: mono ? MONO : undefined }]}
      >
        {value}
      </Text>
      {long ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={open ? '접기' : '더 보기'}
          onPress={() => setOpen((o) => !o)}
          hitSlop={8}
          style={({ pressed }) => ({ alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}
        >
          <Text style={[text.small, { color: c.accent, fontWeight: '600' }]}>{open ? '접기' : '더 보기'}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** 목록 안 묶음 제목(진행 중, 지난 요청 등). 위쪽을 더 띄워 앞 묶음과 나눈다. */
export function SectionTitle({ title, count }: { title: string; count?: number }) {
  const c = useTheme();
  return (
    <Text accessibilityRole="header" style={[text.heading, { color: c.ink, paddingTop: space.xl, paddingBottom: space.sm }]}>
      {title}
      {count ? <Text style={[text.small, { color: c.muted }]}>{`  ${count}`}</Text> : null}
    </Text>
  );
}
