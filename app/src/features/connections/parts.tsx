import { memo, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import { formatWhen } from '@/shared/format';
import { radius, space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText } from '@/shared/ui/ui';
import type { Connection, McpTool } from './api';
import { botCountText, toolCountText } from './form';
import { rowView, toolTagFor } from './google';

/** 주소·헤더·토큰 칸: 자동 대문자·고침을 끈다. */
export const PLAIN = { autoCapitalize: 'none', autoCorrect: false } as const;

/** "도구 3개 · 봇 1개 · 오후 3:05에 받음" */
export function connectionMeta(c: Connection, bots: number | null, now: number): string {
  const when = c.toolsFetchedAt ? `${formatWhen(c.toolsFetchedAt, now)}에 받음` : null;
  return [toolCountText(c), bots === null ? null : botCountText(bots), when].filter(Boolean).join(' · ');
}

/** 연결 한 줄: 이름(꺼졌으면 "꺼짐"), 호스트(Google은 계정 이메일), 도구·봇 수와 받은 때. 누르면 연결 화면으로 간다. */
export const ConnectionRow = memo(function ConnectionRow(props: { connection: Connection; bots: number; now: number; onOpen: (id: number) => void }) {
  const c = useTheme();
  const k = props.connection;
  const meta = connectionMeta(k, props.bots, props.now);
  const v = rowView(k);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[k.name, v.subtitle, k.enabled ? null : '꺼짐', v.tag?.label, meta].filter(Boolean).join(', ')}
      onPress={() => props.onOpen(k.id)}
      style={({ pressed }) => ({ paddingVertical: space.md, gap: space.xs, borderBottomWidth: 1, borderBottomColor: c.line, opacity: pressed ? 0.7 : 1 })}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
        <Text style={[text.body, { color: c.ink, fontWeight: '600', flex: 1 }]} numberOfLines={1}>
          {k.name}
        </Text>
        {k.enabled ? null : <Tag label="꺼짐" />}
        {v.tag ? <Tag label={v.tag.label} strong={v.tag.strong} /> : null}
      </View>
      <Text style={[text.small, { color: c.muted }]} numberOfLines={1}>
        {v.subtitle}
      </Text>
      <Text style={[text.small, { color: c.muted }]}>{meta}</Text>
    </Pressable>
  );
});

/** 작은 테두리 표시(꺼짐, 읽기 전용 등) */
export function Tag({ label, strong }: { label: string; strong?: boolean }) {
  const c = useTheme();
  const color = strong ? c.danger : c.muted;
  return (
    <Text style={[text.small, { color, borderWidth: 1, borderColor: strong ? c.danger : c.line, borderRadius: radius.control, paddingHorizontal: space.sm }]}>
      {label}
    </Text>
  );
}

/** 받아 온 도구 한 개: 이름, 읽기 전용·지울 수 있음(Google은 승인 필요) 표시, 설명(두 줄까지) */
export function ToolItem({ tool, kind }: { tool: McpTool; kind: Connection['kind'] }) {
  const c = useTheme();
  const tag = toolTagFor(kind, tool);
  return (
    <View style={{ gap: space.xs, paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: c.line }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' }}>
        <Text style={[text.body, { color: c.ink, fontWeight: '600', flexShrink: 1 }]}>{tool.name}</Text>
        {tag ? <Tag label={tag.label} strong={tag.strong} /> : null}
      </View>
      {tool.description ? (
        <Text style={[text.small, { color: c.muted }]} numberOfLines={2}>
          {tool.description}
        </Text>
      ) : null}
    </View>
  );
}

/** 연결이 하나도 없을 때: 무엇을 넣는지와 Google 계정 연결·MCP 서버 추가 버튼 */
export function ConnectionsEmpty({ onAdd, google }: { onAdd: () => void; google: ReactNode }) {
  const c = useTheme();
  return (
    <View style={{ gap: space.md, paddingTop: space.xl }}>
      <Text style={[text.heading, { color: c.ink }]}>아직 연결한 서비스가 없어요</Text>
      <Text style={[text.body, { color: c.muted }]}>
        Google 계정에 로그인하면 고른 봇이 내 캘린더·메일·드라이브를 쓸 수 있어요. GitHub·Notion 같은 서비스는 알려 주는 MCP 서버 주소를 넣어 연결해요. 무엇을 바로 하고 무엇을 내 승인 뒤에 할지는 봇마다 정해요.
      </Text>
      {google}
      <Button label="MCP 서버 추가" variant="outline" onPress={onAdd} />
    </View>
  );
}

/** Google 계정 연결 버튼: 누르면 연결을 만들고 Google 로그인 창을 연다. 하는 동안 안내, 만들지 못하면 까닭 */
export function GoogleConnect({ onPress, busy, error }: { onPress: () => void; busy: 'create' | 'login' | null; error: string | null }) {
  const c = useTheme();
  return (
    <View style={{ gap: space.sm }}>
      <Button label="Google 계정 연결" accessibilityLabel="Google 계정 연결, 로그인 창이 열려요" onPress={onPress} loading={busy !== null} />
      {busy ? (
        <Text style={[text.small, { color: c.muted }]}>
          {busy === 'create' ? 'Google 연결을 만드는 중이에요.' : '열린 창에서 Google 계정에 로그인해 주세요. 끝나면 연결 화면으로 가요.'}
        </Text>
      ) : null}
      <ErrorText message={error} />
    </View>
  );
}
