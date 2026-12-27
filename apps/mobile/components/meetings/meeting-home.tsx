import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { joinChoices } from "../../lib/meetings/join-choices";
import type { Room } from "../../lib/meetings/meeting-rooms";
import { canLeave, roomDate, roomStates } from "../../lib/meetings/meeting-rooms";
import { NativeActionButton } from "../native/native-action-button";
import {
  SettingsFooter,
  SettingsGroup,
  SettingsInputRow,
  SettingsRow,
  SettingsSwitch,
} from "../settings/settings-group";
import { EmptyState } from "../ui/empty-state";

export type JoinAction = {
  action: "join";
  url: string;
  approved: true;
  proactive: boolean;
  publicOffers: boolean;
  hostMode: boolean;
  publicReplies: boolean;
};

const notReady = "회의 참가 서비스가 준비 중이에요.";
const consent =
  "참가를 누르면 음성, 화면, 채팅 기록과 OpenAI 분석에 참가자 동의를 받았다고 확인하는 거예요. 참가자에게는 녹화 중인 비서로 보여요.";
const meetCode = /[a-z]{3}-[a-z]{4}-[a-z]{3}/i;

/** 회의 비서의 첫 화면: 참가 중인 회의나 링크 한 칸, 그 아래 회의 기록. */
export function MeetingHome({
  rooms,
  pendingRooms,
  ready,
  notice,
  url,
  busy,
  onUrl,
  onJoin,
  onLeave,
  onOpen,
}: {
  rooms: Room[];
  pendingRooms: string[];
  ready: boolean;
  notice?: string;
  url: string;
  busy: boolean;
  onUrl: (url: string) => void;
  onJoin: (action: JoinAction) => void;
  onLeave: (room: Room) => void;
  onOpen: (record: string) => void;
}) {
  const live = rooms.find((room) => canLeave(room) || room.status === "leaving");
  return (
    <>
      {live ? (
        <SettingsGroup footer={live.error || undefined}>
          <SettingsRow
            prominent
            title={live.title}
            detail={roomStates(live, pendingRooms).join(", ")}
            chevron="right"
            onPress={() => onOpen(live.id)}
          />
          {canLeave(live) ? (
            <SettingsRow destructive title="나가기" disabled={busy} onPress={() => onLeave(live)} />
          ) : null}
        </SettingsGroup>
      ) : ready ? (
        <JoinForm url={url} busy={busy} onUrl={onUrl} onJoin={onJoin} />
      ) : notice ? null : (
        <SettingsFooter>{notReady}</SettingsFooter>
      )}
      {notice ? <SettingsFooter>{notice}</SettingsFooter> : null}
      <SettingsGroup label="회의 기록">
        {rooms
          .filter((room) => room !== live)
          .map((room) => (
            <SettingsRow
              key={room.id}
              title={room.title}
              detail={roomDate(room)}
              value={roomStates(room, pendingRooms)[0]}
              chevron="right"
              onPress={() => onOpen(room.id)}
            />
          ))}
      </SettingsGroup>
      {ready && !rooms.length ? (
        <EmptyState
          title="아직 회의 기록이 없어요"
          message="내 비서와의 대화에 Google Meet 링크를 보내도 바로 들어가요."
        />
      ) : null}
      <SettingsGroup>
        <SettingsRow title="개인 대화" chevron="right" onPress={() => onOpen("home")} />
        <SettingsRow title="할 일" chevron="right" onPress={() => onOpen("tasks")} />
      </SettingsGroup>
    </>
  );
}

function JoinForm({
  url,
  busy,
  onUrl,
  onJoin,
}: {
  url: string;
  busy: boolean;
  onUrl: (url: string) => void;
  onJoin: (action: JoinAction) => void;
}) {
  const saved = useSyncExternalStore(joinChoices.subscribe, joinChoices.get);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => void joinChoices.load().finally(() => setLoaded(true)), []);
  const [open, setOpen] = useState(false);
  const [hostMode, setHost] = useState(false);
  const [replies, setReplies] = useState(false);
  // 다른 회의에는 앞 회의의 주최자 선택을 쓰지 않는다. 참가해서 칸을 비울 때도 끈다.
  const code = meetCode.exec(url)?.[0].toLowerCase();
  const last = useRef(code);
  useEffect(() => {
    if (last.current && last.current !== code) {
      setHost(false);
      setReplies(false);
    }
    last.current = code;
  }, [code]);
  const { proactive } = saved;
  // 위 선택을 끄면 딸린 선택은 감춘다. 감춘 값은 보내지 않는다.
  const publicOffers = proactive && saved.publicOffers;
  const publicReplies = hostMode && replies;
  const choose = (change: Partial<typeof saved>) =>
    void joinChoices.set({ ...joinChoices.get(), ...change });
  const summary = [
    hostMode ? "내가 주최" : "",
    publicReplies ? "모두에게 답장" : "",
    publicOffers ? "모두에게 제안" : proactive ? "나에게만 제안" : "제안 안 함",
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <>
      <SettingsGroup footer={consent}>
        <SettingsInputRow
          accessibilityLabel="회의 링크"
          placeholder="Google Meet 링크"
          keyboardType="url"
          autoCapitalize="none"
          autoCorrect={false}
          value={url}
          editable={!busy}
          onChangeText={onUrl}
        />
      </SettingsGroup>
      <NativeActionButton
        label="참가"
        busy={busy}
        disabled={busy || !loaded || !url.trim()}
        onPress={() =>
          onJoin({
            action: "join",
            url: url.trim(),
            approved: true,
            proactive,
            publicOffers,
            hostMode,
            publicReplies,
          })
        }
      />
      <SettingsGroup
        footer={
          open
            ? "제안을 켜면 자막을, 전체 채팅 제안을 켜면 내 채팅 답변도 OpenAI로 보내요. “응, 찾아봐”라고 답하면 웹에서 찾아 짧게 공유해요."
            : undefined
        }
      >
        <SettingsRow
          title="참가 방식"
          detail={loaded ? summary : undefined}
          disabled={!loaded}
          chevron={open ? "down" : "right"}
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen(!open)}
        />
        {open ? (
          <SettingsSwitch
            label="조사할 내용 먼저 제안"
            detail="나만 볼 수 있어요."
            value={proactive}
            disabled={busy}
            onChange={(value) => choose({ proactive: value })}
          />
        ) : null}
        {open && proactive ? (
          <SettingsSwitch
            label="전체 채팅에 먼저 제안"
            detail="참가자 모두에게 보여요."
            value={publicOffers}
            disabled={busy}
            onChange={(value) => choose({ publicOffers: value })}
          />
        ) : null}
        {open ? (
          <SettingsSwitch
            label="내가 주최하는 회의"
            detail="주최자의 @비서 요청을 8건까지 처리해요."
            value={hostMode}
            disabled={busy}
            onChange={setHost}
          />
        ) : null}
        {open && hostMode ? (
          <SettingsSwitch
            label="전체 채팅으로 답장"
            detail="참가자 모두에게 보여요."
            value={publicReplies}
            disabled={busy}
            onChange={setReplies}
          />
        ) : null}
      </SettingsGroup>
    </>
  );
}
