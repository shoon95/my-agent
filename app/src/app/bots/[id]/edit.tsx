import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { checkText, LIMITS } from '@/features/bots/form';
import { type Bot, useBotEdit } from '@/features/bots/hooks';
import { BotScreen } from '@/features/bots/parts';
import { Button, ErrorText, goBack, TextField } from '@/shared/ui/ui';

/** 이름과 역할 고치기. 저장하면(바뀐 것이 없으면 보내지 않고) 허브로 돌아간다. */
export default function BotEdit() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const e = useBotEdit(id);
  return (
    <BotScreen title={() => '이름과 역할'} b={e}>
      {(bot) => <Form bot={bot} e={e} />}
    </BotScreen>
  );
}

function Form({ bot, e }: { bot: Bot; e: ReturnType<typeof useBotEdit> }) {
  const [name, setName] = useState(bot.name);
  const [title, setTitle] = useState(bot.title);

  async function save() {
    if (!e.check({ name: checkText(name, '이름', LIMITS.name), title: checkText(title, '역할', LIMITS.title) })) return;
    if (await e.save({ name: name.trim(), title: title.trim() })) goBack({ pathname: '/bots/[id]', params: { id: bot.id } });
  }

  return (
    <>
      <TextField
        label={`이름 (${LIMITS.name}자까지)`}
        value={name}
        onChangeText={(v) => {
          setName(v);
          e.touch('name');
        }}
        error={e.fieldError('name')}
      />
      <TextField
        label="역할 (짧게, 이름 아래에 보여요)"
        value={title}
        onChangeText={(v) => {
          setTitle(v);
          e.touch('title');
        }}
        placeholder="일정·알림"
        error={e.fieldError('title')}
      />
      <ErrorText message={e.formError} />
      <Button label="저장" onPress={save} loading={e.saving} />
    </>
  );
}
