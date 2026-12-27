import type { PersonConnection, PersonSettings } from "@rakazo/contracts";
import {
  errorCode,
  isServerUnreachable,
  isUnreadableResponse,
  localizedClock,
  personNameLine,
  sharedAccountName,
} from "@rakazo/core";
import { useRouter } from "expo-router";
import { useState } from "react";
import { useConfirmationGuard } from "../../lib/native/use-confirmation-guard";
import { accountRpcQuery, refreshRpcQueries, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { deviceTimeZone } from "../../lib/routines/routine";

type Hours = PersonSettings["hours"];
type Opened = "invite" | "join" | PersonConnection;
type Ask = "invite" | "preview" | "accept" | "confirm" | "update" | "end" | "block";
type Question = { title: string; body: string; action: string; destructive?: boolean };
/** 기기의 알림 창, 확인 창, 공유 창. 화면이 넣어 준다. */
export type PhoneDialogs = {
  /** `then`은 "확인"을 누른 뒤에 한다. */
  tell: (title: string, body: string, then?: () => void) => void;
  confirm: (question: Question & { onAction: () => void; onClose: () => void }) => void;
  share: (message: string) => Promise<unknown>;
};

/** 월요일부터. 서버는 일요일을 0으로 센다. */
export const DAYS = [
  [1, "월"],
  [2, "화"],
  [3, "수"],
  [4, "목"],
  [5, "금"],
  [6, "토"],
  [0, "일"],
] as const;
const STATES = {
  needs_confirm: ["확인 필요", "내 초대를 받았어요. 눌러서 확인해 주세요."],
  waiting: ["확인 대기", "상대가 확인하면 이어져요."],
  connected: ["연결됨", ""],
  blocked: ["차단함", "눌러서 차단을 풀 수 있어요."],
} as const;

export const peopleRead = () => accountRpcQuery("people/list");
export const matchesRead = () => accountRpcQuery("people/matches");
/** 함께 다시 읽는다. 부탁만 새것이면 누구의 것인지 모를 수 있다. */
export function refreshPeople() {
  void refreshRpcQueries("people/list");
  void refreshRpcQueries("people/matches");
}
export const shownName = (person: PersonConnection) =>
  person.settings?.label || person.name || "이름 없는 사람";
/** 통째로 붙여 넣은 글 속의 서로 다른 초대 코드. 서버의 코드는 언제나 43자라 긴 주소나 구분선과 갈린다. */
const inviteCodes = (text: string) => [
  ...new Set(text.match(/[A-Za-z0-9_-]+/g)?.filter((word) => word.length === 43)),
];

function clock(minute: number): string {
  if (minute === 1440) return "자정";
  const [hour, rest] = [Math.floor(minute / 60), minute % 60];
  return localizedClock(`${hour}:${String(rest).padStart(2, "0")}`, "ko-KR");
}
export function hoursText({ days, startMinute, endMinute }: Hours): string {
  const chosen = DAYS.filter(([day]) => days.includes(day)).map(([, name]) => name);
  return `${chosen.length === 7 ? "매일" : chosen.join(", ")} ${clock(startMinute)}~${clock(endMinute)}`;
}
/** 고친 것이 있는지 견준다. 요일은 누른 차례와 상관없다. */
export const draftKey = (label: string, hours: Hours) =>
  JSON.stringify([label, { ...hours, days: [...hours.days].sort() }]);
/** 30분마다. 지금 값이 그 사이에 있으면 함께 넣는다. */
const times = (from: number, to: number, now: number) =>
  [...new Set([...Array.from({ length: 49 }, (_, index) => index * 30), now])]
    .filter((minute) => minute >= from && minute <= to)
    .sort((a, b) => a - b)
    .map((minute) => ({ key: String(minute), label: clock(minute) }));

const FAILED: Record<Ask | "unblock", string> = {
  invite: "초대를 만들지 못했어요",
  preview: "초대를 열지 못했어요",
  accept: "초대를 받지 못했어요",
  confirm: "연결하지 못했어요",
  update: "저장하지 못했어요",
  end: "연결을 끊지 못했어요",
  block: "차단하지 못했어요",
  unblock: "차단을 풀지 못했어요",
};
/** 답만 잃었을 수 있어, 서버가 이미 했을 때도 맞는 말을 한다. */
const LOST: Partial<typeof FAILED> = {
  invite:
    "인터넷 연결을 확인해 주세요. 다시 누르면 새 초대를 만들어요. 앞의 초대가 이미 만들어졌다면 24시간 뒤에 사라져요.",
  preview: "인터넷 연결을 확인하고 다시 눌러 주세요.",
  accept: "이미 받았을 수 있어요. 이 창을 닫고 목록을 새로 고쳐, 이 사람이 있는지 먼저 봐 주세요.",
};
/** 서버가 연결이나 초대를 찾지 못했을 때. 누가 끊었는지는 알 수 없으니 말하지 않는다. */
const USED =
  "24시간이 지났거나 이미 쓴 초대일 수 있어요. 목록에 없는 사람이면 새 초대를 받아 주세요.";
const GONE: Partial<Record<Ask | "unblock", [string, string]>> = {
  preview: [FAILED.preview, USED],
  accept: [FAILED.accept, USED],
  block: [
    FAILED.block,
    "연결을 찾을 수 없어 차단되지 않았어요. 이 사람의 초대를 열거나 연결을 확인해 주지 않으면 다시 이어지지 않아요.",
  ],
  unblock: ["이미 풀린 차단이에요", "목록을 다시 읽었어요."],
};
const ENDED: [string, string] = ["이미 끝난 연결이에요", "목록을 다시 읽었어요."];
/** 앞에서 누른 것의 답을 잃었다면, 찾지 못한 까닭이 그것이 이미 됐기 때문일 수 있다. */
const MAYBE_DONE: typeof GONE = {
  accept: ["이미 받은 초대일 수 있어요", "목록을 다시 읽었어요. 이 사람이 있는지 봐 주세요."],
  block: ["이미 차단했을 수 있어요", '목록을 다시 읽었어요. "차단함"으로 보이는지 봐 주세요.'],
};
const REFUSED: Record<string, string> = {
  CONFLICT: "내가 차단한 사람의 초대예요. 목록에서 차단을 푼 뒤 다시 열어 주세요.",
  FORBIDDEN: "지금 공간은 다른 사람과 함께 쓰고 있어요. 혼자 쓰는 공간으로 바꾼 뒤 다시 해 주세요.",
  TOO_MANY_REQUESTS:
    "아직 쓰지 않은 초대가 너무 많아요. 초대가 쓰이거나 24시간이 지나면 다시 만들 수 있어요.",
};
/** 이미 목록에 있는 사람의 초대는 서버가 쓰지 않고 그대로 둔다. */
const ALREADY = {
  connected: "이미 이어진 사람이에요. 바꿀 것은 목록에서 이 사람을 눌러 고쳐 주세요.",
  waiting: "이 사람의 초대를 전에 받았고, 상대가 확인하면 이어져요.",
  needs_confirm:
    "이 사람이 내 초대를 먼저 받아서 내가 확인할 차례예요. 목록에서 이 사람을 눌러 주세요.",
} as const;

/** 답이 오지 않았거나 본문이 깨졌다. 어느 쪽이든 서버는 이미 했을 수 있다. */
const answerLost = (error: Error) => isServerUnreachable(error) || isUnreadableResponse(error);

/** 알림 창의 제목과 글. */
function problem(error: Error, ask: Ask | "unblock", lost = false): [string, string] {
  if (answerLost(error))
    return [
      "서버의 답을 받지 못했어요",
      LOST[ask] ??
        "이미 반영됐을 수 있어요. 인터넷 연결을 확인하고 목록을 새로 고쳐 먼저 봐 주세요.",
    ];
  const code = String(errorCode(error));
  if (code === "NOT_FOUND") return (lost && MAYBE_DONE[ask]) || GONE[ask] || ENDED;
  return [FAILED[ask], REFUSED[code] ?? "잠시 뒤 다시 시도해 주세요."];
}

/** 확인 창은 한 번에 하나만 띄우고, 묻는 사이 화면을 떠났으면 하지 않는다. */
export function useQuestion(confirm: PhoneDialogs["confirm"]) {
  const begin = useConfirmationGuard();
  return (question: Question, run: () => void) => {
    const request = begin();
    if (!request) return;
    confirm({
      ...question,
      onClose: request.finish,
      onAction: () => {
        request.finish();
        if (request.current()) run();
      },
    });
  };
}

/** 이어진 사람의 목록. */
export function usePeople(phone: PhoneDialogs) {
  const read = peopleRead();
  const list = useScreenQuery(read);
  const question = useQuestion(phone.confirm);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [notice, setNotice] = useState("");
  const [retried, setRetried] = useState(false);
  const refresh = () => {
    setRetried(true);
    refreshPeople();
  };
  const unblock = useSave({
    save: (id: string, send) => send("people/unblock", { id }),
    stale: [read.queryKey],
    onSaved: () => setNotice("차단을 풀었어요. 다시 이으려면 새 초대가 필요해요."),
    onFailed: (error) => {
      phone.tell(...problem(error, "unblock"));
      refresh();
    },
  });
  // 옛 서버는 모르는 주소에 404로 답한다. 답을 알기 전에도 자리를 만들지 않는다.
  const missing = (list.error as { status?: number } | null)?.status === 404;
  return {
    shown:
      missing || (list.isPending && !retried) ? "nothing" : list.isPending ? "loading" : "list",
    known: list.data !== undefined,
    /** 한 번이라도 읽은 목록. 주고받은 부탁은 이것이 있어야 보인다. */
    all: list.data,
    rows: (list.data ?? []).map((person) => {
      const [state, detail] = STATES[person.state];
      return {
        person,
        title: shownName(person),
        value: state,
        detail: detail || (person.settings ? hoursText(person.settings.hours) : ""),
      };
    }),
    trouble: !list.isError
      ? ""
      : list.data
        ? "마지막으로 확인한 목록이에요. 인터넷 연결을 확인해 주세요."
        : "다른 사람과의 연결을 불러오지 못했어요.",
    fetching: list.isFetching,
    unblocking: unblock.pending,
    notice,
    opened,
    refresh,
    close: (message = "") => {
      setOpened(null);
      setNotice(message);
    },
    show: (next: Opened) => {
      setNotice("");
      if (typeof next === "string" || next.state !== "blocked") return setOpened(next);
      question(
        {
          title: `${shownName(next)} 님의 차단을 풀까요?`,
          body: "다시 초대를 주고받을 수 있게 돼요. 끊긴 연결이 돌아오지는 않아요.",
          action: "차단 풀기",
        },
        () => unblock.run(next.id),
      );
    },
  } as const;
}

/** 초대와 연결 하나를 다루는 창. 초대 코드와 입력은 여기에만 있어, 닫거나 계정이 바뀌면 함께 사라진다. */
export function usePersonSheet({
  opened,
  phone,
  onClose,
  reload,
}: {
  opened: Opened;
  phone: PhoneDialogs;
  onClose: (message?: string) => void;
  reload: () => void;
}) {
  const router = useRouter();
  const question = useQuestion(phone.confirm);
  const account = useScreenQuery(accountRpcQuery("me"));
  const me = account.data;
  const person = typeof opened === "string" ? null : opened;
  const [invite, setInvite] = useState<{ message: string; until: string } | null>(null);
  const [pasted, setPasted] = useState("");
  /** 미리 본 초대. 받을 때는 붙여 넣은 글이 아니라 여기 담긴 코드를 보낸다. */
  const [seen, setSeen] = useState<{ name: string; code: string } | null>(null);
  /** 받기나 차단의 답을 잃은 적이 있다. */
  const [lost, setLost] = useState(false);
  const saved = person?.settings;
  const [label, setLabel] = useState(saved?.label ?? "");
  const [hours, setHours] = useState<Hours>(
    saved?.hours ?? {
      days: DAYS.map(([day]) => day),
      startMinute: 540,
      endMinute: 1260,
      timeZone: deviceTimeZone() ?? "Asia/Seoul",
    },
  );
  const codes = inviteCodes(pasted);
  const act = useSave({
    sensitive: true,
    // 연결이 끝나면 그 사람과 주고받은 부탁도 목록에서 사라진다.
    stale: [peopleRead().queryKey, matchesRead().queryKey],
    /** 저장이 끝난 뒤 화면에서 할 일을 돌려준다. 그사이 계정이 바뀌면 하지 않는다. */
    save: async (ask: Ask, send): Promise<() => void> => {
      const settings = { label, hours };
      const id = person?.id ?? "";
      switch (ask) {
        case "invite": {
          const made = await send("people/invite", undefined);
          const until = new Date(made.expiresAt).toLocaleString("ko-KR", {
            dateStyle: "medium",
            timeStyle: "short",
          });
          const message = `앱에서 저와 연결해 주세요. "연결"의 "다른 사람"에서 "받은 초대 열기"를 누르고 이 메시지를 그대로 붙여 넣으면 돼요. ${until}까지 한 사람만 쓸 수 있어요.\n\n${made.code}`;
          return () => {
            setInvite({ message, until });
            share(message);
          };
        }
        case "preview": {
          const code = codes[0]!;
          const { name } = await send("people/previewInvite", { code });
          return () => setSeen({ name, code });
        }
        case "accept": {
          // 앞 판의 서버는 already를 보내지 않는다. 그때는 새로 받은 것으로 본다.
          const { already } = await send("people/accept", { code: seen!.code, ...settings });
          if (!already)
            return () => onClose("초대를 받았어요. 상대가 확인했는지는 이 목록에서 볼 수 있어요.");
          return () =>
            phone.tell(
              "이 초대는 받지 않았어요",
              `${ALREADY[already]} 방금 정한 이름과 시간은 저장하지 않았어요.`,
              onClose,
            );
        }
        case "confirm":
          await send("people/confirm", { id, ...settings });
          return () => onClose("연결했어요.");
        case "update":
          await send("people/update", { id, ...settings });
          return () => onClose("설정을 저장했어요.");
        case "end":
          await send("people/end", { id, block: false });
          return () => onClose("연결을 끊었어요.");
        case "block":
          await send("people/end", { id, block: true });
          return () => onClose("차단했어요. 상대에게는 끊긴 것으로만 보여요.");
      }
    },
    onSaved: (done) => done(),
    onFailed: (error, ask) => {
      reload();
      if (answerLost(error)) setLost(lost || ask === "accept" || ask === "block");
      const gone = errorCode(error) === "NOT_FOUND";
      // 끝난 연결은 창을 닫고, 못 쓰게 된 초대는 붙여 넣는 자리로 돌아가 다시 받게 한다. 창을 먼저
      // 닫으면 아이폰에서 알림도 함께 사라질 수 있어, 알림을 읽은 뒤에 닫는다.
      const closes = gone && (person !== null || lost);
      if (gone && !closes) setSeen(null);
      phone.tell(...problem(error, ask, lost), closes ? onClose : undefined);
    },
  });
  function share(message: string) {
    void phone
      .share(message)
      .catch(() => phone.tell("공유 창을 열지 못했어요", "다시 보내기를 눌러 주세요."));
  }

  const pasting = opened === "join" && !seen;
  const filling = !pasting && opened !== "invite";
  const mine = me ? sharedAccountName(me.name) : null;
  const nameFailed = !me && account.isError;
  const fromEmail = !!mine && me?.email.split("@")[0]?.toLowerCase() === mine.toLowerCase();
  const named = personNameLine(label) !== "";
  const [title, submit, ask] = person
    ? person.state === "needs_confirm"
      ? (["초대한 사람이 맞나요?", "연결", "confirm"] as const)
      : ([shownName(person), "저장", "update"] as const)
    : opened === "invite"
      ? (["초대 보내기", undefined, "invite"] as const)
      : pasting
        ? (["받은 초대 열기", "다음", "preview"] as const)
        : (["이 초대를 받을까요?", "받기", "accept"] as const);
  return {
    title,
    submitLabel: submit,
    canSubmit: filling
      ? named && hours.days.length > 0 && (person !== null || mine !== null)
      : codes.length === 1,
    submit: () => act.run(ask),
    busy: act.pending,
    person,
    unsaved: !!saved && draftKey(label, hours) !== draftKey(saved.label, saved.hours),
    pasting,
    filling,
    pasted,
    setPasted,
    pastedHint:
      codes.length > 1
        ? "서로 다른 초대가 들어 있어요. 초대 하나만 남겨 주세요."
        : pasted.trim() && !codes.length
          ? "초대를 찾지 못했어요. 상대가 보낸 메시지를 통째로 붙여 넣어 주세요."
          : "상대가 보낸 메시지를 통째로 붙여 넣으면 돼요.",
    /** 상대가 스스로 정한 이름. 아직 모르면 null. */
    theirs: person || seen ? (person ?? seen)?.name || "없음" : null,
    theirsHint:
      person?.state === "connected"
        ? undefined
        : "이름은 상대가 스스로 정한 것이에요. 초대를 주고받은 그 사람이 맞는지 직접 확인해 주세요.",
    mine: nameFailed ? "불러오지 못했어요" : mine === null ? "확인하는 중" : mine || "없음",
    mineHint: nameFailed
      ? "내 이름을 불러와야 초대를 보내거나 받을 수 있어요."
      : fromEmail
        ? "메일 주소의 앞부분과 같아요."
        : undefined,
    /** 내 이름을 읽지 못한 적이 있고 아직 모를 때만. 다시 읽는 동안에도 남는다. */
    reloadMine: !me && account.errorUpdateCount > 0 ? () => void account.refetch() : null,
    readingMine: account.isFetching,
    changeMine: () => {
      onClose();
      router.push("/profile");
    },
    label,
    setLabel,
    labelHint:
      label.trim() && !named
        ? "이모지만으로는 저장할 수 없어요. 글자나 숫자를 넣어 주세요."
        : "나만 봐요. 글자나 숫자를 넣어 주세요.",
    hours,
    toggleDay: (day: number) =>
      setHours({
        ...hours,
        days: hours.days.includes(day)
          ? hours.days.filter((other) => other !== day)
          : [...hours.days, day],
      }),
    starts: times(0, hours.endMinute - 1, hours.startMinute),
    setStart: (minute: string) => setHours({ ...hours, startMinute: Number(minute) }),
    ends: times(hours.startMinute + 1, 1440, hours.endMinute),
    setEnd: (minute: string) => setHours({ ...hours, endMinute: Number(minute) }),
    calendarOff: person?.settings?.calendarReady === false,
    inviteLabel: invite ? "다시 보내기" : "초대 만들어 보내기",
    inviteHint: invite
      ? `${invite.until}까지 한 사람이 쓸 수 있어요. 상대가 받으면 목록에 나타나고, 내가 확인해야 이어져요. 이 창을 닫으면 같은 초대를 다시 보낼 수 없어요.`
      : "초대는 24시간 동안 한 사람만 쓸 수 있어요. 믿을 수 있는 사람에게만 직접 보내 주세요.",
    canInvite: mine !== null,
    sendInvite: () => (invite ? share(invite.message) : act.run("invite")),
    end: (block: boolean) => {
      if (!person) return;
      const name = shownName(person);
      question(
        {
          title: block ? `${name} 님을 차단할까요?` : `${name} 님과 연결을 끊을까요?`,
          body: `${block ? "연결이 끊기고, 차단을 풀 때까지 서로의 초대가 통하지 않아요. 상대에게는 끊긴 것으로만 보여요." : "두 사람의 설정이 바로 지워지고, 다시 이으려면 새 초대가 필요해요."} 아직 쓰지 않은 내 초대도 모두 취소돼요. 잡은 약속은 각자 달력에 남아요.`,
          action: block ? "차단" : "끊기",
          destructive: true,
        },
        () => act.run(block ? "block" : "end"),
      );
    },
  };
}
