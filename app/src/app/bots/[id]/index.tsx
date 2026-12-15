import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useAuth } from '@/features/auth/auth';
import { cloneName, cloneNotice, levelsOf, MODE_SHORT, modelLabel, routineSummary, toolMode, validateCloneName } from '@/features/bots/form';
import { type Bot, useBot, useCloneBot } from '@/features/bots/hooks';
import { BotScreen, HubRow, Notice } from '@/features/bots/parts';
import { botConnectionSummary } from '@/features/connections/form';
import { prDigestNotice } from '@/features/github/form';
import { useRoutineList } from '@/features/routines/hooks';
import { botSkillSummary } from '@/features/skills/form';
import { useSkillList } from '@/features/skills/hooks';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Avatar, Button, botColor, SectionTitle, TextField } from '@/shared/ui/ui';

type Sub = 'edit' | 'instructions' | 'skills' | 'tools' | 'connections' | 'advanced';

/**
 * 봇 설정 허브(bots/x): 얼굴·이름·역할, 하는 일(지침·스킬·예약), 설정(도구와 승인·연결·고급), 복제.
 * 각 줄은 하위 화면으로 가고, 돌아오면 다시 읽어 바뀐 요약을 보인다. 복제하면 새 봇의 허브로 바뀐다(?cloned=예약 수).
 * PR 정리 봇을 새로 만들고 오면 ?made=pr(또는 웹훅 예약을 못 만든 nohook)이 붙어 꺼 둔 예약을 알린다.
 */
export default function BotHub() {
  const c = useTheme();
  const { id, cloned, made } = useLocalSearchParams<{ id: string; cloned?: string; made?: string }>();
  const b = useBot(id);
  const { routines, failed: routinesFailed } = useRoutineList(id);
  const { skills, failed: skillsFailed } = useSkillList();
  const { avatarColor } = useAuth();
  const [notice, setNotice] = useState(
    cloned !== undefined ? cloneNotice(Number(cloned) || 0) : made === 'pr' || made === 'nohook' ? prDigestNotice(made === 'nohook') : null,
  );
  const open = (sub: Sub) => {
    setNotice(null);
    router.push({ pathname: `/bots/[id]/${sub}` as const, params: { id } });
  };

  return (
    <BotScreen title={(bot) => (bot ? `${bot.name} 설정` : '봇 설정')} b={b}>
      {(bot, options) => (
        <>
          <Notice message={notice} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`이름과 역할 편집, ${bot.name}, ${bot.title}`}
            onPress={() => open('edit')}
            style={({ pressed }) => ({ alignItems: 'center', gap: space.xs, paddingVertical: space.md, opacity: pressed ? 0.7 : 1 })}
          >
            <Avatar name={bot.name} color={botColor(bot.id, avatarColor)} size={72} />
            <Text style={[text.title, { color: c.ink, paddingTop: space.sm }]}>{bot.name}</Text>
            <Text style={[text.body, { color: c.muted }]}>{bot.title}</Text>
            <Text style={[text.small, { color: c.accent, fontWeight: '600' }]}>편집</Text>
          </Pressable>
          <View>
            <SectionTitle title="하는 일" />
            <HubRow label="지침" value={bot.systemPrompt.split('\n')[0]} onPress={() => open('instructions')} />
            <HubRow
              label="스킬"
              value={skills ? botSkillSummary(skills, id) : skillsFailed ? '불러오지 못했어요' : '불러오는 중'}
              onPress={() => open('skills')}
            />
            <HubRow
              label="예약"
              value={routines ? routineSummary(routines) : routinesFailed ? '불러오지 못했어요' : '불러오는 중'}
              onPress={() => router.push({ pathname: '/routines', params: { botId: id } })}
            />
            <SectionTitle title="설정" />
            <HubRow label="도구와 승인" value={MODE_SHORT[toolMode(levelsOf(bot.tools, options, bot.id), options)]} onPress={() => open('tools')} />
            <HubRow label="연결" value={botConnectionSummary(bot.connectionIds)} onPress={() => open('connections')} />
            <HubRow label="고급" value={modelLabel(bot.model, options)} onPress={() => open('advanced')} />
          </View>
          <CloneSection bot={bot} />
        </>
      )}
    </BotScreen>
  );
}

/** 복제: 버튼을 누르면 새 이름 칸이 열린다(처음 값 "<이름> 사본"). 복제하면 새 봇의 허브로 바꾼다. */
function CloneSection({ bot }: { bot: Bot }) {
  const c = useTheme();
  const cl = useCloneBot(bot);
  const [name, setName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function clone() {
    if (name === null) return;
    const bad = validateCloneName(name);
    setError(bad);
    if (bad) return;
    const r = await cl.clone(name.trim());
    if (r) router.replace({ pathname: '/bots/[id]', params: { id: r.bot.id, cloned: String(r.routinesCopied) } });
  }

  return (
    <View style={{ gap: space.md }}>
      <Text style={[text.small, { color: c.muted }]}>
        복제하면 역할, 설명, 지침, 모델, 도구 단계를 그대로 복사해 새 봇을 만들어요. 예약은 꺼진 채로 옮기고, 대화와 기억은 옮기지 않아요.
      </Text>
      {name === null ? (
        <Button
          label="이 봇 복제하기"
          variant="outline"
          onPress={() => {
            setError(null);
            cl.clearError();
            setName(cloneName(bot.name));
          }}
        />
      ) : (
        <>
          <TextField
            label="새 봇 이름"
            value={name}
            onChangeText={(v) => {
              setName(v);
              setError(null);
              cl.clearError();
            }}
            error={error ?? cl.error}
          />
          <View style={{ flexDirection: 'row', gap: space.sm }}>
            <View style={{ flex: 1 }}>
              <Button label="취소" variant="outline" onPress={() => setName(null)} />
            </View>
            <View style={{ flex: 1 }}>
              <Button label="복제" onPress={clone} loading={cl.cloning} accessibilityLabel={`${bot.name} 복제`} />
            </View>
          </View>
        </>
      )}
    </View>
  );
}
