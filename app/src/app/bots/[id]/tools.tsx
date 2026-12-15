import { useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { applyMode, grantsOf, type Levels, levelsOf, MODES, type ToolMode, toolMode, toolsError, usedTools } from '@/features/bots/form';
import { type Bot, type BotOptions, useBotEdit } from '@/features/bots/hooks';
import { BotScreen, Notice, OptionRow, ToolRow } from '@/features/bots/parts';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText, goBack, SectionTitle } from '@/shared/ui/ui';

/**
 * 도구와 승인: 기본·읽기만·도구마다 가운데 하나를 고른다. 도구마다를 고를 때만 도구별 단계 표가 열린다.
 * 기본·읽기만은 저장된 봇의 도구를 기준으로 다시 계산하니, 방식을 오가도 처음 쓰던 도구가 사라지지 않는다.
 */
export default function BotTools() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const e = useBotEdit(id);
  return (
    <BotScreen title={() => '도구와 승인'} b={e}>
      {(bot, options) => <Form bot={bot} options={options} e={e} />}
    </BotScreen>
  );
}

function Form({ bot, options, e }: { bot: Bot; options: BotOptions; e: ReturnType<typeof useBotEdit> }) {
  const c = useTheme();
  const base = useMemo(() => levelsOf(bot.tools, options, bot.id), [bot, options]);
  const [levels, setLevels] = useState<Levels>(base);
  const [mode, setMode] = useState<ToolMode>(() => toolMode(base, options));
  const used = usedTools(levels, options);

  function pick(m: ToolMode) {
    setMode(m);
    if (m !== 'custom') setLevels(applyMode(base, options, m));
    e.touch('tools');
  }

  async function save() {
    if (!e.check({ tools: toolsError(levels, options) })) return;
    if ((await e.save({ tools: grantsOf(levels, options, bot.tools) })) === 'saved') goBack({ pathname: '/bots/[id]', params: { id: bot.id } });
  }

  return (
    <>
      <Text style={[text.small, { color: c.muted }]}>봇이 도구를 얼마나 알아서 쓸지 정해요.</Text>
      <View style={{ gap: space.sm }}>
        {MODES.map((m) => (
          <OptionRow key={m.mode} label={m.label} summary={m.summary} selected={mode === m.mode} onPress={() => pick(m.mode)} />
        ))}
      </View>
      {mode === 'custom' ? (
        <View style={{ gap: space.md }}>
          {options.tools.map((o) => (
            <ToolRow
              key={o.name}
              tool={o}
              level={levels[o.name]}
              onChange={(l) => {
                setLevels((x) => ({ ...x, [o.name]: l }));
                e.touch('tools');
              }}
            />
          ))}
        </View>
      ) : null}
      <View>
        <SectionTitle title="쓰는 도구" count={used.length} />
        <Text style={[text.small, { color: c.muted }]}>{used.length ? used.join(' · ') : '쓰는 도구가 없어요. 대화만 해요.'}</Text>
      </View>
      <ErrorText message={e.fieldError('tools') ?? e.formError} />
      <Button label="저장" onPress={save} loading={e.saving} />
      <Notice message={e.unchanged ? '바뀐 것이 없어요.' : null} />
    </>
  );
}
