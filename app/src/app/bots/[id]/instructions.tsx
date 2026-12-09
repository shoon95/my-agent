import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Text } from 'react-native';
import { checkText, LIMITS } from '@/features/bots/form';
import { type Bot, useBotEdit } from '@/features/bots/hooks';
import { BotScreen, Notice } from '@/features/bots/parts';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText, goBack, TextField } from '@/shared/ui/ui';

/** 지침 고치기: 큰 여러 줄 입력 하나. 저장하면 허브로 돌아가고, 바뀐 것이 없으면 그렇다고 알린다. */
export default function BotInstructions() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const e = useBotEdit(id);
  return (
    <BotScreen title={() => '지침'} b={e}>
      {(bot) => <Form bot={bot} e={e} />}
    </BotScreen>
  );
}

function Form({ bot, e }: { bot: Bot; e: ReturnType<typeof useBotEdit> }) {
  const c = useTheme();
  const [value, setValue] = useState(bot.systemPrompt);

  async function save() {
    if (!e.check({ systemPrompt: checkText(value, '지침', LIMITS.systemPrompt) })) return;
    if ((await e.save({ systemPrompt: value.trim() })) === 'saved') goBack({ pathname: '/bots/[id]', params: { id: bot.id } });
  }

  return (
    <>
      <Text style={[text.small, { color: c.muted }]}>봇이 어떻게 일할지 적어요. 봇은 대화할 때마다 이 지침을 먼저 읽어요.</Text>
      <TextField
        label={`지침 (${LIMITS.systemPrompt}자까지)`}
        value={value}
        onChangeText={(v) => {
          setValue(v);
          e.touch('systemPrompt');
        }}
        placeholder="어떻게 일할지 적어요."
        multiline
        style={{ minHeight: 320, paddingTop: space.md, textAlignVertical: 'top' }}
        error={e.fieldError('systemPrompt')}
      />
      <ErrorText message={e.formError} />
      <Button label="저장" onPress={save} loading={e.saving} />
      <Notice message={e.unchanged ? '바뀐 것이 없어요.' : null} />
    </>
  );
}
