import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import type { Levels } from '@/features/bots/form';
import type { Bot } from '@/features/bots/hooks';
import { BotScreen, Notice, ToolRow } from '@/features/bots/parts';
import { connectionLevels, connectionLevelsError, toggleId, toolOptions } from '@/features/connections/form';
import { rowView } from '@/features/connections/google';
import { type Connection, useBotConnections } from '@/features/connections/hooks';
import { Toggle } from '@/features/routines/parts';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText, goBack } from '@/shared/ui/ui';

/**
 * 봇 하나의 연결(bots/x/connections): 모든 연결을 보이고 이 봇이 쓸지 스위치로 고른다.
 * 쓰는 연결은 도구마다 바로·확인 후·내 승인·끔을 고른다(하한보다 느슨한 단계는 막힌다). 저장을 눌러야 보낸다.
 */
export default function BotConnections() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const c = useTheme();
  const e = useBotConnections(id);
  return (
    <BotScreen title={(bot) => (bot ? `${bot.name} 연결` : '연결')} b={e.b}>
      {(bot) =>
        e.connections ? <Form bot={bot} connections={e.connections} e={e} /> : <ActivityIndicator color={c.accent} style={{ padding: space.xl }} />
      }
    </BotScreen>
  );
}

function Form({ bot, connections, e }: { bot: Bot; connections: Connection[]; e: ReturnType<typeof useBotConnections> }) {
  const c = useTheme();
  const [ids, setIds] = useState(bot.connectionIds);
  const base = useMemo(() => connectionLevels(bot.tools, connections), [bot, connections]);
  const [levels, setLevels] = useState<Levels>(base);
  const [error, setError] = useState<string | null>(null);
  const [unchanged, setUnchanged] = useState(false);
  const touch = () => (setError(null), setUnchanged(false), e.clearError());

  async function save() {
    const bad = connectionLevelsError(levels, connections.filter((k) => ids.includes(k.id)));
    setError(bad);
    if (bad) return;
    const r = await e.save(ids, levels);
    if (r === 'same') setUnchanged(true);
    if (r === 'saved') goBack({ pathname: '/bots/[id]', params: { id: bot.id } });
  }

  if (!connections.length)
    return (
      <View style={{ gap: space.md }}>
        <Text style={[text.body, { color: c.muted }]}>아직 연결한 서비스가 없어요. 먼저 MCP 서버를 연결하면 여기서 이 봇이 쓸지 골라요.</Text>
        <Button label="연결 추가" variant="outline" onPress={() => router.push('/connections/new')} />
      </View>
    );

  return (
    <>
      <Text style={[text.small, { color: c.muted }]}>켠 연결의 도구만 이 봇이 써요. 도구마다 얼마나 알아서 쓸지 정해요.</Text>
      {connections.map((k) => {
        const on = ids.includes(k.id);
        const tools = toolOptions(k);
        return (
          <View key={k.id} style={{ gap: space.md, paddingBottom: space.md, borderBottomWidth: 1, borderBottomColor: c.line }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 44 }}>
              <View style={{ flex: 1, gap: space.xs }}>
                <Text style={[text.heading, { color: c.ink }]} numberOfLines={1}>{k.name}</Text>
                <Text style={[text.small, { color: c.muted }]} numberOfLines={1}>{[rowView(k).subtitle, k.enabled ? null : '연결이 꺼져 있어 쓰지 않아요'].filter(Boolean).join(' · ')}</Text>
              </View>
              <Toggle label={`${k.name} 쓰기`} value={on} onChange={(v) => (setIds((x) => toggleId(x, k.id, v)), touch())} />
            </View>
            {on && !tools.length ? <Text style={[text.small, { color: c.muted }]}>받아 온 도구가 없어요. 연결 화면에서 도구 목록을 다시 받아 주세요.</Text> : null}
            {on ? tools.map((o) => <ToolRow key={o.name} tool={o} level={levels[o.name] ?? o.default} onChange={(l) => (setLevels((x) => ({ ...x, [o.name]: l })), touch())} />) : null}
          </View>
        );
      })}
      <ErrorText message={error ?? e.error} />
      <Button label="저장" onPress={save} loading={e.saving} />
      <Notice message={unchanged ? '바뀐 것이 없어요.' : null} />
      <Button label="연결 관리" variant="outline" onPress={() => router.push('/connections')} />
    </>
  );
}
