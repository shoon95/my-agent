import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { checkText, LIMITS } from '@/features/bots/form';
import { type Bot, type BotOptions, useBotEdit } from '@/features/bots/hooks';
import { BotScreen, Notice, OptionRow } from '@/features/bots/parts';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText, goBack, TextField } from '@/shared/ui/ui';

/** 고급: 모델과, 비서가 일을 맡길 때 보는 설명. 저장하면 허브로 돌아간다. */
export default function BotAdvanced() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const e = useBotEdit(id);
  return (
    <BotScreen title={() => '고급'} b={e}>
      {(bot, options) => <Form bot={bot} options={options} e={e} />}
    </BotScreen>
  );
}

function Form({ bot, options, e }: { bot: Bot; options: BotOptions; e: ReturnType<typeof useBotEdit> }) {
  const c = useTheme();
  const [model, setModel] = useState(bot.model);
  const [description, setDescription] = useState(bot.description);

  async function save() {
    if (!e.check({ description: checkText(description, '설명', LIMITS.description) })) return;
    if ((await e.save({ model, description: description.trim() })) === 'saved') goBack({ pathname: '/bots/[id]', params: { id: bot.id } });
  }

  return (
    <>
      <View style={{ gap: space.sm }}>
        <Text accessibilityRole="header" style={[text.heading, { color: c.ink }]}>
          모델
        </Text>
        {options.models.map((m) => (
          <OptionRow
            key={m.id}
            label={m.label}
            summary={m.summary}
            selected={model === m.id}
            onPress={() => {
              setModel(m.id);
              e.touch('model');
            }}
          />
        ))}
        {!options.models.some((m) => m.id === model) ? (
          <Text style={[text.small, { color: c.muted }]}>지금 모델: {model}. 바꾸려면 위에서 골라 주세요.</Text>
        ) : null}
      </View>
      <TextField
        label={`비서가 일을 맡길 때 보는 설명 (${LIMITS.description}자까지)`}
        value={description}
        onChangeText={(v) => {
          setDescription(v);
          e.touch('description');
        }}
        placeholder="어떤 일을 맡는지 한두 문장으로 적어요."
        multiline
        style={{ minHeight: 112, paddingTop: space.md, textAlignVertical: 'top' }}
        error={e.fieldError('description')}
      />
      <ErrorText message={e.formError} />
      <Button label="저장" onPress={save} loading={e.saving} />
      <Notice message={e.unchanged ? '바뀐 것이 없어요.' : null} />
    </>
  );
}
