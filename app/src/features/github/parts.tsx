import { type Href, router, useNavigation } from 'expo-router';
import { useEffect, useRef } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { StatusTag } from '@/features/dev/parts';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText, LoadFailed } from '@/shared/ui/ui';
import { PR_BOT_ID, type SetupStep, stepTag } from './form';
import { usePrDigest } from './hooks';

/** 할 일마다 가는 화면과 버튼 글 */
const GO: Record<SetupStep['key'], { label: string; href: Href }> = {
  project: { label: '프로젝트 추가', href: '/dev/projects/edit' },
  token: { label: '토큰 넣기', href: '/connections/github' },
};

const openBot = (params: Record<string, string> = {}) => router.replace({ pathname: '/bots/[id]', params: { id: PR_BOT_ID, ...params } });

/** 만들기 전 할 일 한 줄: 제목, 됨·필요·선택 표시, 설명, 아직이면 그 화면으로 가는 버튼 */
function StepRow({ step }: { step: SetupStep }) {
  const c = useTheme();
  return (
    <View style={{ gap: space.sm, paddingVertical: space.md, borderBottomWidth: 1, borderBottomColor: c.line }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
        <Text style={[text.body, { color: c.ink, fontWeight: '600', flex: 1 }]}>{step.title}</Text>
        <StatusTag {...stepTag(step)} />
      </View>
      <Text style={[text.small, { color: c.muted }]}>{step.text}</Text>
      {step.done ? null : <Button label={GO[step.key].label} variant="outline" onPress={() => router.push(GO[step.key].href)} />}
    </View>
  );
}

/**
 * 새 봇 화면에서 PR 정리를 골랐을 때: 무엇을 하는 봇인지, 만들기 전 할 일, 만들기 버튼.
 * 이미 있으면 그 봇을 여는 길을 준다. 만들면 그 봇의 설정 허브로 바뀐다(?made=pr 또는 nohook).
 */
export function PrDigestPanel() {
  const c = useTheme();
  const p = usePrDigest();
  const nav = useNavigation();
  // 만드는 동안 패널이 닫혔거나(다른 템플릿·화면) 이 화면을 떠났으면 끝나도 화면을 바꾸지 않는다. 봇은 목록에 생긴다.
  // 효과가 다시 시작되면(개발 모드의 StrictMode 등) 다시 true로 둔다.
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  async function create() {
    const r = await p.create();
    if (r && shown.current && nav.isFocused()) openBot({ made: r.webhookSkipped ? 'nohook' : 'pr' });
  }

  if (!p.setup) return p.failed ? <LoadFailed message="만들 준비가 됐는지 확인하지 못했어요." onRetry={p.reload} /> : <ActivityIndicator color={c.accent} style={{ padding: space.xl }} />;
  const exists = p.setup.exists || !!p.error?.exists;
  return (
    <View style={{ gap: space.md }}>
      {p.failed ? <LoadFailed message="새로 불러오지 못했어요. 보이는 내용은 예전 것일 수 있어요." onRetry={p.reload} /> : null}
      <Text style={[text.small, { color: c.muted }]}>
        프로젝트에 등록한 GitHub 저장소의 열린 PR·리뷰·CI를 읽고, 확인할 곳과 승인할 곳만 짧게 알려 줘요. 읽기만 하고 댓글·merge는 하지 않아요. 아침 예약과 PR 웹훅 예약은 꺼 둔 채로 함께 만들어요.
      </Text>
      {exists ? (
        <>
          <Text style={[text.body, { color: c.ink }]}>PR 정리 봇이 이미 있어요. 하나만 만들 수 있어요.</Text>
          <Button label="PR 정리 봇 열기" onPress={() => openBot()} />
        </>
      ) : (
        <>
          <View>
            {p.setup.steps.map((s) => (
              <StepRow key={s.key} step={s} />
            ))}
          </View>
          <ErrorText message={p.error?.text ?? null} />
          {p.setup.ready ? null : <Text style={[text.small, { color: c.muted }]}>필요한 일을 마치면 만들 수 있어요.</Text>}
          <Button label="PR 정리 봇 만들기" onPress={() => void create()} loading={p.creating} disabled={!p.setup.ready} />
        </>
      )}
    </View>
  );
}
