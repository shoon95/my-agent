import { memo, useState } from 'react';
import { Platform, Pressable, Share, Text, View } from 'react-native';
import { Notice } from '@/features/bots/parts';
import { API_URL } from '@/shared/api/client';
import { formatWhen } from '@/shared/format';
import { radius, space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText } from '@/shared/ui/ui';
import type { Job, Project, Worker } from './api';
import { jobView, lastSignal, projectWorkersText, type Tone, workerConfig } from './form';

const MONO = Platform.select({ ios: 'Menlo', default: 'monospace' });

/** 작은 테두리 상태 표시(켜짐, 진행 중, 실패 등) */
export function StatusTag({ label, tone }: { label: string; tone: Tone }) {
  const c = useTheme();
  const color = c[tone];
  return <Text style={[text.small, { color, fontWeight: '600', borderWidth: 1, borderColor: tone === 'muted' ? c.line : color, borderRadius: radius.control, paddingHorizontal: space.sm }]}>{label}</Text>;
}

/** 목록 한 줄: 제목과 상태 표시, 보조 줄. 누르면 onPress */
function Row(props: { title: string; tag?: { label: string; tone: Tone }; lines: string[]; onPress: () => void }) {
  const c = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[props.title, props.tag?.label, ...props.lines].filter(Boolean).join(', ')}
      onPress={props.onPress}
      style={({ pressed }) => ({ paddingVertical: space.md, gap: space.xs, borderBottomWidth: 1, borderBottomColor: c.line, opacity: pressed ? 0.7 : 1 })}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
        <Text style={[text.body, { color: c.ink, fontWeight: '600', flex: 1 }]} numberOfLines={1}>
          {props.title}
        </Text>
        {props.tag ? <StatusTag {...props.tag} /> : null}
      </View>
      {props.lines.map((l) => (
        <Text key={l} style={[text.small, { color: c.muted }]} numberOfLines={2}>
          {l}
        </Text>
      ))}
    </Pressable>
  );
}

export const WorkerRow = memo(function WorkerRow({ worker, now, onOpen }: { worker: Worker; now: number; onOpen: (id: number) => void }) {
  const tag = { label: worker.online ? '켜짐' : '꺼짐', tone: worker.online ? ('accent' as const) : ('muted' as const) };
  return <Row title={worker.name} tag={tag} lines={[lastSignal(worker, now)]} onPress={() => onOpen(worker.id)} />;
});

export const ProjectRow = memo(function ProjectRow({ project, workers, onOpen }: { project: Project; workers: Worker[]; onOpen: (id: number) => void }) {
  return <Row title={project.name} lines={[project.repo, projectWorkersText(project, workers)]} onPress={() => onOpen(project.id)} />;
});

/** 작업 한 줄: 제목·상태, "#3 · 프로젝트 · 오후 3:05", 진행 메모(없으면 상태 설명) */
export const JobRow = memo(function JobRow(props: { job: Job; project: string; workerName: (id: number) => string; now: number; onOpen: (id: number) => void }) {
  const j = props.job;
  const v = jobView(j, props.workerName);
  const meta = `#${j.id} · ${props.project} · ${formatWhen(j.updatedAt, props.now)}`;
  const line = j.status === 'running' && j.note ? j.note : v.detail;
  return <Row title={j.title} tag={v} lines={[meta, line]} onPress={() => props.onOpen(j.id)} />;
});

/** 웹은 클립보드에 넣고, 폰은 공유 창을 연다(공유 창에서 복사하거나 컴퓨터로 보낸다). 새 라이브러리 없이 한다. */
async function copyText(value: string): Promise<boolean> {
  const clip = (globalThis as { navigator?: { clipboard?: { writeText(s: string): Promise<void> } } }).navigator?.clipboard;
  if (Platform.OS === 'web' && clip) return clip.writeText(value).then(() => true);
  return (await Share.share({ message: value })).action === Share.sharedAction;
}

/**
 * 작업자 토큰을 한 번만 보이고 설치 방법을 안내한다(worker/README.md 요약).
 * 이 화면을 떠나면 토큰은 다시 볼 수 없다. 서버에는 해시만 있다.
 */
export function TokenPanel({ token, onDone }: { token: string; onDone: () => void }) {
  const c = useTheme();
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const web = Platform.OS === 'web';
  const copy = () =>
    copyText(token).then(
      (ok) => (setError(null), setNotice(ok ? (web ? '토큰을 복사했어요.' : '토큰을 보냈어요.') : null)),
      () => setError('복사하지 못했어요. 토큰을 길게 눌러 직접 복사해 주세요.'),
    );
  const mono = [text.small, { color: c.ink, fontFamily: MONO }];
  const steps: [string, string | null][] = [
    ['1. 컴퓨터에 Node 24 이상, git, Claude Code 로그인을 준비하고 저장소의 worker 폴더에서 설치해요.', 'pnpm install'],
    ['2. 설정 파일 ~/.config/my-agent-worker/config.json 에 서버 주소와 토큰을 넣어요.', workerConfig(API_URL)],
    ['3. 남이 읽지 못하게 막고 작업자를 켜요. 켜지면 이 앱에 "켜짐"으로 보여요.', 'chmod 600 ~/.config/my-agent-worker/config.json\nnode src/main.ts'],
    ['4. 늘 켜 두려면 worker/README.md의 상시 실행(macOS launchd, 리눅스 systemd)을 따라요.', null],
  ];
  return (
    <View style={{ gap: space.md }}>
      <Text style={[text.heading, { color: c.ink }]}>작업자 토큰</Text>
      <Text style={[text.small, { color: c.danger }]}>이 화면을 떠나면 토큰을 다시 볼 수 없어요. 잃어버리면 컴퓨터 화면에서 토큰을 다시 만들어요.</Text>
      <Text selectable style={[...mono, { backgroundColor: c.surface, borderWidth: 1, borderColor: c.line, borderRadius: radius.control, padding: space.md }]}>
        {token}
      </Text>
      <Button label={web ? '토큰 복사' : '토큰 복사·보내기'} onPress={() => void copy()} />
      <Notice message={notice} />
      <ErrorText message={error} />
      <Text style={[text.heading, { color: c.ink, paddingTop: space.md }]}>컴퓨터에 작업자 켜기</Text>
      {steps.map(([say, code]) => (
        <View key={say} style={{ gap: space.xs }}>
          <Text style={[text.small, { color: c.ink }]}>{say}</Text>
          {code ? (
            <Text selectable style={[...mono, { color: c.muted }]}>
              {code}
            </Text>
          ) : null}
        </View>
      ))}
      <Button label="다 했어요" variant="outline" onPress={onDone} />
    </View>
  );
}
