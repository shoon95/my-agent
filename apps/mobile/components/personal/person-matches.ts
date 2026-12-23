import type { PersonConnection, PersonMatch } from "@rakazo/contracts";
import { errorCode, localDateKey } from "@rakazo/core";
import { useRouter } from "expo-router";
import { useState } from "react";
import { accountRpcQuery, queryClient, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import type { PhoneDialogs } from "./people-connections";
import { matchesRead, shownName, useQuestion } from "./people-connections";

/** "1시간 30분" */
const lengthText = (minutes: number) =>
  `${Math.floor(minutes / 60) || ""}시간 ${minutes % 60}분`.replace(/^시간 | 0분$/, "");

const DAY_MS = 86_400_000;
const daysAfter = (day: string, count: number) =>
  new Date(Date.parse(day) + count * DAY_MS).toISOString().slice(0, 10);
/** "12월 24일(목)" */
function dayText(day: string): string {
  const date = new Date(day);
  return `${date.getUTCMonth() + 1}월 ${date.getUTCDate()}일(${"일월화수목금토"[date.getUTCDay()]})`;
}
const daysText = (day: string, days: number) =>
  days === 1
    ? `${dayText(day)} 하루`
    : `${dayText(day)}부터 ${dayText(daysAfter(day, days - 1))}까지`;
const clockText = (at: Date) =>
  [at.getHours(), at.getMinutes()].map((part) => String(part).padStart(2, "0")).join(":");
/** 시각은 폰의 시간대로 보인다. 캘린더 화면이 그렇게 그려서, 연결의 시간대로 보이면 서로 달라진다. */
const momentText = (at: Date) => `${dayText(localDateKey(at))} ${clockText(at)}`;
/** 서버는 이 순간부터 받지 않는다. 자정이면 "25일 00:00"보다 "24일 23:59"가 알기 쉽다. */
const untilText = (at: Date) =>
  at.getHours() || at.getMinutes()
    ? `${momentText(at)} 전까지`
    : `${momentText(new Date(at.getTime() - 60_000))}까지`;
const spanText = (time: string, minutes: number) =>
  `${momentText(new Date(time))}~${clockText(new Date(Date.parse(time) + minutes * 60_000))}`;

const LIMITS =
  "이 앱의 달력만 봐요. 구글 같은 다른 달력에는 넣지 않고, 거기에만 있는 일정은 겹쳐도 몰라요. 취소로 바꾼 일정도 바쁜 시간으로 봐요. 지우면 비워져요.";

const MY_TURN = "내 차례";
const isMyTurn = ({ mine, state }: PersonMatch) => state === (mine ? "offered" : "waiting");
type View = {
  mark: string;
  title: string;
  /** 목록 한 줄에 제목과 함께 보인다. */
  when?: string;
  text: string;
  /** 끝내는 단추. `ask`가 있으면 먼저 묻는다. */
  leave?: { label: string; hint: string; ask?: string; done: string };
};
/** 상태마다 두 사람이 보는 말. 서버가 가르지 않는 것(거절, 무응답, 끝난 까닭)은 여기서도 가르지 않는다. */
function describe(match: PersonMatch, name: string): View {
  const { mine, state } = match;
  // 고른 뒤에는 고른 시각이 모두 지나도 끝난다. 고르기 전에는 times가 비어 있다.
  const until = untilText(new Date([match.expiresAt, [...match.times].sort().at(-1)].sort()[0]!));
  if (state === "booked")
    return {
      mark: "잡음",
      title: "두 달력에 넣었어요",
      when: spanText(match.times[0]!, match.minutes),
      text: "이 앱의 달력에만 넣었어요. 그 뒤 상대가 지우거나 옮긴 것은 알려 드리지 않으니, 시각을 바꾸려면 서로 이야기해 주세요. 내 일정은 이 연결을 저장한 공간의 캘린더에서 지울 수 있어요.",
    };
  if (state === "closed") {
    const hint = mine
      ? "치우면 이 사람에게 새로 부탁할 수 있어요. 같은 사람에게는 하루에 2번까지예요."
      : "치우면 이 목록에서 사라져요.";
    const leave = { label: "치우기", hint, done: "치웠어요." };
    return { mark: "끝남", title: "시각을 잡지 못했어요", text: "", leave };
  }
  if (mine) {
    const leave = {
      label: "부탁 취소",
      hint: "상대에게도 더 보이지 않아요. 취소한 것도 같은 사람에게 하루 2번에 들어가요.",
      ask: "부탁을 취소할까요?",
      done: "부탁을 취소했어요.",
    };
    const offered = {
      mark: MY_TURN,
      title: "시각을 하나 눌러 주세요",
      text: `${name} 님이 고른 시각이에요. ${until} 잡지 않으면 끝나요.`,
    };
    const waiting = {
      mark: "기다림",
      title: "답을 기다리고 있어요",
      text: `${name} 님이 시각을 고르면 여기에 보여요. ${until} 답이 없으면 끝나요. 알림은 오지 않으니 여기서 확인해 주세요.`,
    };
    return { ...(state === "offered" ? offered : waiting), when: until, leave };
  }
  if (state === "offered")
    return {
      mark: "기다림",
      title: "상대가 고를 차례예요",
      when: until,
      text: `${name} 님이 하나를 누르면 두 달력에 들어가요. ${until} 누르지 않으면 끝나요. 그 전에는 바꿔 보낼 수 있어요.`,
      leave: {
        label: "거두기",
        hint: "거두면 상대에게 시각을 잡지 못했다고 바로 보여요.",
        ask: "고른 시각을 거둘까요?",
        done: "고른 시각을 거뒀어요.",
      },
    };
  return {
    mark: MY_TURN,
    title: "되는 시각을 골라 주세요",
    when: until,
    text: `${name} 님이 함께 만날 시간을 물었어요. ${until} 답하지 않으면 끝나요.`,
    leave: {
      label: "거절",
      hint: `거절해도 상대에게 알리지 않아요. 상대에게는 ${until} 답을 기다리는 것으로 보여요. 그 전에 내가 이 사람에게 새로 부탁하면 거절한 것을 알 수 있어요.`,
      ask: "부탁을 거절할까요?",
      done: "거절했어요. 상대에게 알리지 않아요.",
    },
  };
}

type Ask = "more" | "offer" | "confirm" | "end";
/**
 * 서버가 하지 않았을 때의 제목과, 답을 잃었거나 서버가 넘어져 이미 됐을 수도 있을 때의 글. 뒤의 것은
 * 됐을 때도 안 됐을 때도 맞는 다음 할 일을 알린다.
 */
const FAILED: Record<Ask, [title: string, unsure: string]> = {
  more: ["다른 시각을 찾지 못했어요", "인터넷 연결을 확인하고 다시 눌러 주세요."],
  offer: [
    "시각을 보내지 못했어요",
    "이미 보냈을 수 있어요. 인터넷 연결을 확인하고 다시 보내 주세요. 같은 시각을 또 보내도 괜찮아요.",
  ],
  confirm: [
    "약속을 잡지 못했어요",
    "이미 넣었을 수 있어요. 인터넷 연결을 확인하고 같은 시각을 다시 눌러 주세요. 이미 넣었다면 한 번 더 넣지 않아요.",
  ],
  end: [
    "부탁을 끝내지 못했어요",
    "이미 끝났을 수 있어요. ‘약속’ 목록에 남아 있는지 먼저 봐 주세요.",
  ],
};
/** 내 사정으로 못 한 까닭과 다음에 할 일. */
const REFUSED: Record<string, string> = {
  MATCH_CALENDAR_OFF:
    "내 캘린더 기능이 꺼져 있어요. 계정 설정의 ‘실험실’에서 캘린더를 켠 뒤 다시 해 주세요.",
  MATCH_SHARED_SPACE:
    "이 연결을 저장한 공간을 지금은 혼자 쓰고 있지 않아요. 혼자 쓰는 공간에서 이 사람의 설정을 다시 저장하면 그 공간의 달력을 써요.",
  MATCH_TOO_MANY_ENTRIES:
    "그 무렵 내 달력에 일정이 너무 많아 빈 시간을 찾지 못했어요. 날을 줄이거나 다른 날로 맞춰 주세요.",
};
/** 제목까지 따로 말하는 것. */
const SPECIAL: Record<string, [title: string, body: string]> = {
  "offer BAD_REQUEST": ["그사이 지난 시각이 있어요", "다시 읽었어요. 남은 시각에서 골라 주세요."],
  NOT_FOUND: [
    "이제 바꿀 수 없는 부탁이에요",
    "그사이 끝났거나 이미 잡았을 수 있어요. 목록을 다시 읽었어요.",
  ],
  MATCH_TIME_GONE: [
    "이 시간은 이제 안 돼요",
    "목록을 다시 읽었어요. 다른 시각이 있으면 그것을 눌러 주세요. 없으면 이 부탁을 취소하거나 치운 뒤 새로 부탁할 수 있어요.",
  ],
};
type SheetProps = { phone: PhoneDialogs; onClose: (message?: string) => void };
/** 까닭을 알리고, 이 창에서 더 할 일이 없으면 읽은 뒤 창을 닫는다. */
function report({ phone, onClose }: SheetProps, error: Error, ask: Ask) {
  const code = String(errorCode(error));
  const [failed, maybeDone] = FAILED[ask];
  // 서버가 분명히 거절한 것(400대)만 안 된 것이다. 답을 잃었거나 못 읽었거나 넘어졌으면 알 수 없다.
  const { status = 0 } = error as { status?: number };
  const unsure = status < 400 || status >= 500;
  const [title, body] = unsure
    ? ["됐는지 확인하지 못했어요", maybeDone]
    : (SPECIAL[`${ask} ${code}`] ??
      SPECIAL[code] ?? [failed, REFUSED[code] ?? "잠시 뒤 다시 시도해 주세요."]);
  const over = unsure ? ask === "end" : code === "NOT_FOUND";
  phone.tell(title, body, over ? () => onClose() : undefined);
}

/**
 * 주고받은 부탁의 목록. 사람 목록은 읽지 않고 받는다. 여기서 또 읽으면, 그 읽기에 따라 그려지고 사라지는
 * 화면이 같은 요청을 끝없이 보낸다.
 */
export function useMatches(people: readonly PersonConnection[]) {
  const list = useScreenQuery(matchesRead());
  const [sheet, setSheet] = useState<{ opened: PersonMatch; name: string } | null>(null);
  const [notice, setNotice] = useState("");
  const personOf = (match: PersonMatch) => people.find(({ id }) => id === match.connectionId);
  // 방금 이어진 사람의 것이면 사람 목록이 아직 옛것이다. 기한이 있어 말없이 숨기지 않는다.
  const unnamed = list.data?.some((match) => isMyTurn(match) && !personOf(match));
  const rows = (list.data ?? [])
    .flatMap((match) => {
      const person = personOf(match);
      // 고르기가 곧 동의라, 누구의 부탁인지 모르면 보이지 않는다. 사람 목록을 다시 읽으면 나온다.
      if (!person) return [];
      const name = shownName(person);
      const view = describe(match, name);
      return {
        match,
        name,
        turn: isMyTurn(match),
        title: `${name} 님과 약속 잡기`,
        value: view.mark,
        detail: [view.title, view.when].filter(Boolean).join("\n"),
      };
    })
    .sort((a, b) => Number(b.turn) - Number(a.turn));
  // 옛 서버는 모르는 주소에 404로 답한다. 그때는 아무 말도 하지 않는다.
  const missing = (list.error as { status?: number } | null)?.status === 404;
  return {
    hint: unnamed
      ? "누구의 것인지 아직 모르는 약속 부탁이 있어요. 새로 고쳐 주세요."
      : list.isError && !missing
        ? `${list.data ? "마지막으로 확인한 약속 목록이에요. 그 뒤에 온 부탁은 보이지 않아요." : "주고받은 약속 부탁을 불러오지 못했어요."} 인터넷 연결을 확인하고 목록을 새로 고쳐 주세요.`
        : "",
    rows,
    notice,
    sheet,
    open: (opened: PersonMatch, name: string) => {
      setNotice("");
      setSheet({ opened, name });
    },
    close: (message = "") => {
      setSheet(null);
      setNotice(message);
    },
  };
}

const GONE: View = {
  mark: "끝남",
  title: "이제 볼 수 없는 부탁이에요",
  text: "그사이 끝났을 수 있어요. 창을 닫아 주세요.",
};
type Act =
  | { ask: "more" | "offer" }
  | { ask: "confirm"; time: string }
  | { ask: "end"; shown: PersonMatch };

/** 부탁 하나를 다루는 창. 상태가 바뀌면 창을 닫지 않고 다음 상태를 보인다. */
export function useMatchSheet({
  opened,
  name,
  phone,
  onClose,
}: SheetProps & { opened: PersonMatch; name: string }) {
  const router = useRouter();
  const question = useQuestion(phone.confirm);
  const all = matchesRead();
  const list = useScreenQuery(all);
  const [picked, setPicked] = useState(opened.mine ? [] : opened.times);
  const [sent, setSent] = useState(false);
  // 언제나 첫 회차를 묻는다. 서버는 더 뽑은 것이 있으면 그것까지 준다. 더 뽑는 것은 단추만 한다.
  const read = accountRpcQuery("people/matchTimes", { id: opened.id, round: 1 });
  /** 됐다는 답을 들은 것을 목록에 적는다. 다시 읽지 못해도 창의 말과 단추가 서버와 같다. */
  const note = (next?: Pick<PersonMatch, "state" | "times">) =>
    queryClient.setQueryData<PersonMatch[]>(all.queryKey, (known) =>
      known?.flatMap((one) => (one.id !== opened.id ? one : next ? { ...one, ...next } : [])),
    );
  const act = useSave({
    stale: [all.queryKey, read.queryKey],
    save: async (input: Act, send) => {
      const { id } = opened;
      if (input.ask === "more") await send("people/matchTimes", { id, round: 2 });
      if (input.ask === "offer") {
        await send("people/offerMatch", { id, times: picks });
        note({ state: "offered", times: picks });
      }
      if (input.ask === "confirm") {
        await send("people/confirmMatch", { id, time: input.time });
        note({ state: "booked", times: [input.time] });
      }
      if (input.ask === "end") {
        await send("people/endMatch", { id });
        note();
      }
    },
    onSaved: (_, input) => {
      if (input.ask === "end") onClose(view.leave?.done);
      setSent(input.ask === "offer");
    },
    onFailed: (error, input) => {
      void list.refetch();
      if (choosing) void found.refetch();
      report({ phone, onClose }, error, input.ask);
    },
  });
  // 끝낸 것은 목록에서 먼저 빠지지만, 창이 닫힐 때까지는 보던 그대로 둔다.
  const ending = act.pending && act.input?.ask === "end" ? act.input.shown : undefined;
  const latest = ending ?? list.data?.find(({ id }) => id === opened.id);
  // 새로 읽은 목록에 없으면 끝난 것이다. 읽지 못했으면 앞의 목록이 남아 있어 여기에 오지 않는다.
  const match: PersonMatch = latest ?? { ...opened, state: "closed", times: [] };
  const view = latest ? describe(latest, name) : GONE;
  const choosing = !match.mine && (match.state === "waiting" || match.state === "offered");
  /** 보낸 사람이 하나를 누를 차례다. */
  const confirming = match.mine && match.state === "offered";
  const found = useScreenQuery(read, { enabled: choosing });
  const times = [...(choosing ? (found.data?.times ?? []) : match.times)].sort();
  const picks = times.filter((time) => picked.includes(time));
  const code = String(errorCode(found.error));
  const toggle = (time: string) => {
    setSent(false);
    setPicked(picks.includes(time) ? picks.filter((other) => other !== time) : [...picks, time]);
  };
  const confirm = (time: string) =>
    question(
      {
        title: `${spanText(time, match.minutes)}에 잡을까요?`,
        body: "두 사람의 이 앱 달력에 바로 들어가요. 잡은 뒤에는 여기서 취소할 수 없어요.",
        action: "잡기",
      },
      () => act.run({ ask: "confirm", time }),
    );
  return {
    ...view,
    busy: act.pending,
    asked: daysText(match.fromDay, match.days),
    length: lengthText(match.minutes),
    choosing,
    booked: match.state === "booked",
    loading: choosing && found.isFetching && !found.data,
    trouble:
      !choosing || found.data || found.isFetching
        ? ""
        : code === "NOT_FOUND"
          ? "이제 답할 수 없는 부탁이에요. 창을 닫아 주세요."
          : (REFUSED[code] ?? "시각을 불러오지 못했어요. 인터넷 연결을 확인해 주세요."),
    retry: () => void found.refetch(),
    /** 시각마다 누르면 할 일. 고르는 칸에만 `checked`가 있고, 잡은 시각은 누를 것이 없다. */
    times: times.map((time) => {
      const [key, title] = [time, spanText(time, match.minutes)];
      if (choosing)
        return { key, title, checked: picks.includes(time), onPress: () => toggle(time) };
      if (!confirming) return { key, title };
      return { key, title, value: "잡기", tinted: true, onPress: () => confirm(time) };
    }),
    /** 누르면 달력에 들어간다는 말. 누르는 것 바로 곁에 보인다. */
    consent: confirming
      ? "누르면 두 사람의 이 앱 달력에 들어가요."
      : choosing && times.length
        ? "상대가 이 가운데 하나를 누르면 내 달력에 바로 들어가요. 다시 묻지 않아요."
        : "",
    limits: choosing || confirming ? LIMITS : "",
    none:
      !choosing || !found.data || times.length
        ? ""
        : `두 달력에서 함께 비는 시간을 찾지 못했어요.${found.data.round === 2 ? " 다른 날로 다시 부탁해 달라고 상대에게 이야기해 주세요." : ""}`,
    /** 고른 뒤에는 서버가 더 뽑지 않는다. */
    canMore: match.state === "waiting" && found.data?.round === 1,
    /** 더 찾았는데 늘지 않았을 수도 있어 끝까지 찾았다고 알린다. */
    all: choosing && found.data?.round === 2 && times.length > 0,
    more: () => act.run({ ask: "more" }),
    sent,
    offerLabel: picks.length ? `고른 시각 ${picks.length}개 보내기` : "고른 시각 보내기",
    canOffer: picks.length > 0 && picks.join() !== [...match.times].sort().join(),
    offer: () => act.run({ ask: "offer" }),
    end: () => {
      const { ask: title, hint: body, label: action } = view.leave!;
      const run = () => act.run({ ask: "end", shown: match });
      if (title) question({ title, body, action, destructive: true }, run);
      else run();
    },
    openCalendar: () => {
      onClose();
      router.push("/calendar");
    },
  };
}
