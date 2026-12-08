import { memo } from 'react';
import { Pressable, Text, View } from 'react-native';
import { formatWhen } from '@/shared/format';
import { radius, space, text, useTheme } from '@/shared/ui/theme';
import { Button } from '@/shared/ui/ui';
import type { Connection, McpTool } from './api';
import { botCountText, hostOf, toolCountText, toolTag } from './form';

/** 주소·헤더·토큰 칸: 자동 대문자·고침을 끈다. */
export const PLAIN = { autoCapitalize: 'none', autoCorrect: false } as const;

/** "도구 3개 · 봇 1개 · 오후 3:05에 받음" */
export function connectionMeta(c: Connection, bots: number | null, now: number): string {
  const when = c.toolsFetchedAt ? `${formatWhen(c.toolsFetchedAt, now)}에 받음` : null;
  return [toolCountText(c), bots === null ? null : botCountText(bots), when].filter(Boolean).join(' · ');
}

/** 연결 한 줄: 이름(꺼졌으면 "꺼짐"), 호스트, 도구·봇 수와 받은 때. 누르면 연결 화면으로 간다. */
export const ConnectionRow = memo(function ConnectionRow(props: { connection: Connection; bots: number; now: number; onOpen: (id: number) => void }) {
  const c = useTheme();
  const k = props.connection;
  const meta = connectionMeta(k, props.bots, props.now);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[k.name, hostOf(k.url), k.enabled ? null : '꺼짐', k.oauth?.status === 'reauth_required' ? '다시 로그인 필요' : null, meta].filter(Boolean).join(', ')}
      onPress={() => props.onOpen(k.id)}
      style={({ pressed }) => ({ paddingVertical: space.md, gap: space.xs, borderBottomWidth: 1, borderBottomColor: c.line, opacity: pressed ? 0.7 : 1 })}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
        <Text style={[text.body, { color: c.ink, fontWeight: '600', flex: 1 }]} numberOfLines={1}>
          {k.name}
        </Text>
        {k.enabled ? null : <Tag label="꺼짐" />}
        {k.oauth?.status === 'reauth_required' ? <Tag label="다시 로그인 필요" strong /> : null}
      </View>
      <Text style={[text.small, { color: c.muted }]} numberOfLines={1}>
        {hostOf(k.url)}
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

/** 받아 온 도구 한 개: 이름, 읽기 전용·지울 수 있음 표시, 설명(두 줄까지) */
export function ToolItem({ tool }: { tool: McpTool }) {
  const c = useTheme();
  const tag = toolTag(tool);
  return (
    <View style={{ gap: space.xs, paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: c.line }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' }}>
        <Text style={[text.body, { color: c.ink, fontWeight: '600', flexShrink: 1 }]}>{tool.name}</Text>
        {tag ? <Tag label={tag} strong={tool.destructiveHint === true} /> : null}
      </View>
      {tool.description ? (
        <Text style={[text.small, { color: c.muted }]} numberOfLines={2}>
          {tool.description}
        </Text>
      ) : null}
    </View>
  );
}

/** 연결이 하나도 없을 때: 무엇을 넣는지와 추가 버튼 */
export function ConnectionsEmpty({ onAdd }: { onAdd: () => void }) {
  const c = useTheme();
  return (
    <View style={{ gap: space.md, paddingTop: space.xl }}>
      <Text style={[text.heading, { color: c.ink }]}>아직 연결한 서비스가 없어요</Text>
      <Text style={[text.body, { color: c.muted }]}>
        GitHub·Notion 같은 서비스가 알려 주는 MCP 서버 주소를 넣으면, 고른 봇이 그 서비스의 도구로 일을 할 수 있어요. 무엇을 바로 하고 무엇을 내 승인 뒤에 할지는 봇마다 정해요.
      </Text>
      <Button label="연결 추가" onPress={onAdd} />
    </View>
  );
}
