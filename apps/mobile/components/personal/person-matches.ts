import type { MatchRequest, PersonConnection, PersonMatch } from "@rakazo/contracts";
import { errorCode, localDateKey, requestedDays, sharedStarts, wallClock } from "@rakazo/core";
import { useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { accountRpcQuery, queryClient, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { deviceTimeZone } from "../../lib/routines/routine";
import type { PhoneDialogs } from "./people-connections";
import {
  draftKey,
  hoursText,
  matchesRead,
  peopleRead,
  shownName,
  useQuestion,
} from "./people-connections";

/** 한 번에 부탁하는 가장 적은 날. 2로 올리면 하루는 고를 수 없다. */
const FEWEST_DAYS: number = 1;
/**
 * 찾는 시간이 약속 길이의 이 배보다 적으면, 받은 사람이 그때의 일정을 절반 넘게 짐작할 수 있어 먼저 알리고
 * 묻는다. 날을 늘려도 정한 시간이 짧으면 똑같이 드러나서 날의 수로 가르지 않는다. 재어서 정한 값이다.
 */
const TELLING_TIMES = 20;
/** 서버는 오늘부터 30일 뒤까지, 한 번에 14일까지 받는다. */
const [MOST_DAYS, LAST_DAY_AHEAD] = [14, 30];
const LENGTHS = [30, 60, 90, 120];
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

type Ask = "request" | "more" | "offer" | "confirm" | "end";
/**
 * 서버가 하지 않았을 때의 제목과, 답을 잃었거나 서버가 넘어져 이미 됐을 수도 있을 때의 글. 뒤의 것은
 * 됐을 때도 안 됐을 때도 맞는 다음 할 일을 알린다.
 */
const FAILED: Record<Ask, [title: string, unsure: string]> = {
  request: [
    "부탁하지 못했어요",
    "이미 부탁했을 수 있어요. ‘약속’ 목록에 이 부탁이 있는지 먼저 봐 주세요.",
  ],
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
  MATCH_ALREADY_SENT:
    "이미 부탁한 것이 있어요. ‘약속’ 목록에서 그것을 취소하거나 치운 뒤 다시 부탁해 주세요.",
  MATCH_ALREADY_RECEIVED: "이 사람이 부탁한 것이 있어요. ‘약속’ 목록에서 먼저 답해 주세요.",
  MATCH_DAILY_LIMIT:
    "하루에 같은 사람에게 2번, 모두 5번까지 부탁할 수 있어요. 취소한 것도 세요. 하루가 지난 뒤 다시 해 주세요.",
};
const NOTHING =
  "고른 날에는 내가 이 사람에게 정한 요일과 시간 안에서 만날 수 있는 시각이 없어요. 날을 늘리거나 약속 길이를 줄여 주세요.";
/** 제목까지 따로 말하는 것. */
const SPECIAL: Record<string, [title: string, body: string]> = {
  "request NOT_FOUND": ["이미 끝난 연결이에요", "목록을 다시 읽었어요."],
  "request BAD_REQUEST": [FAILED.request[0], "오늘부터 30일 안의 날로 다시 골라 주세요."],
  "request UNREAD": [
    "부탁하지 않았어요",
    "보여 주는 시간이 그대로인지 확인하지 못했어요. 인터넷 연결을 확인하고 다시 눌러 주세요.",
  ],
  "request NOTHING": ["부탁하지 않았어요", NOTHING],
  "request TELLING": [
    "아직 부탁하지 않았어요",
    "그사이 남은 시각이 줄어서, 상대가 내 일정을 짐작하기 쉬워졌어요. 안내를 읽고 다시 눌러 주세요.",
  ],
  "request HOURS_CHANGED": [
    "보여 주는 시간이 바뀌었어요",
    "다른 기기에서 이 사람에게 보여 주는 요일이나 시간을 바꿔서 아직 부탁하지 않았어요. 창을 닫고 이 사람을 다시 눌러 확인해 주세요.",
  ],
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
  const over = unsure ? ask === "request" || ask === "end" : /NOT_FOUND|ALREADY|CHANGED/.test(code);
  phone.tell(title, body, over ? () => onClose() : undefined);
}

/** 부탁의 목록을 읽지 못했다. 옛 서버는 모르는 주소에 404로 답하는데, 그때는 약속 얘기를 하지 않는다. */
const failed = (list: { isError: boolean; error: unknown }) =>
  list.isError && (list.error as { status?: number }).status !== 404;

/**
 * 주고받은 부탁의 목록. 사람 목록은 읽지 않고 받는다. 여기서 또 읽으면, 그 읽기에 따라 그려지고 사라지는
 * 화면이 같은 요청을 끝없이 보낸다. `todo`면 내가 할 일이 있는 것만 보인다.
 */
export function useMatches(people: readonly PersonConnection[], todo = false) {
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
    .filter(({ turn }) => turn || !todo)
    .sort((a, b) => Number(b.turn) - Number(a.turn));
  return {
    hint: unnamed
      ? "누구의 것인지 아직 모르는 약속 부탁이 있어요. 새로 고쳐 주세요."
      : todo
        ? ""
        : failed(list)
          ? `${list.data ? "마지막으로 확인한 약속 목록이에요. 그 뒤에 온 부탁은 보이지 않아요." : "주고받은 약속 부탁을 불러오지 못했어요."} 인터넷 연결을 확인하고 목록을 새로 고쳐 주세요.`
          : list.data
            ? "연결된 사람을 누르면 함께 비는 시간을 찾아 약속을 잡을 수 있어요."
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

/** 오늘 화면. 내 차례인 부탁이 있을 때만 사람 목록을 읽는다. */
export function useTodayMatches() {
  const matches = useScreenQuery(matchesRead());
  const mine = (matches.data ?? []).some(isMyTurn);
  const people = useScreenQuery(peopleRead(), { enabled: mine });
  return {
    /** 답해서 내 차례가 아니게 되어도 그대로 준다. 거두면 열린 창이 결과를 보이기 전에 사라진다. */
    people: people.data,
    trouble: failed(matches)
      ? "새로 온 약속 부탁이 있는지 확인하지 못했어요. 화면을 당겨 새로 고쳐 주세요."
      : mine && people.isError && !people.data
        ? "약속 부탁이 누구의 것인지 불러오지 못했어요. 화면을 당겨 새로 고쳐 주세요."
        : "",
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

/** 보내기 직전에 폰이 멈춘 부탁. 서버가 거절한 것처럼 알리되, 됐을 수도 있다고 하지 않는다. */
const stopped = (code: string) => Object.assign(new Error(code), { status: 409, code });
/** 이어진 사람에게 함께 비는 시간을 찾아 달라고 부탁한다. 사람을 누른 창 안에서 연다. */
export function useMatchRequest({
  person,
  unsaved,
  phone,
  onClose,
  reload,
}: SheetProps & { person: PersonConnection | null; unsaved: boolean; reload: () => void }) {
  const question = useQuestion(phone.confirm);
  const matches = useScreenQuery(matchesRead());
  const [asking, setAsking] = useState(false);
  const hours = person?.settings?.hours;
  // 서버는 연결에 정한 시간대로 날을 센다.
  const now = wallClock(new Date(), hours?.timeZone);
  const today = now.slice(0, 10);
  const [draft, setDraft] = useState({ fromDay: daysAfter(today, 1), days: 7, minutes: 60 });
  // 자정이 지나 첫날이 어제가 됐으면 오늘로 옮긴다.
  const fromDay = [draft.fromDay, today].sort()[1]!;
  const ahead = (Date.parse(fromDay) - Date.parse(today)) / DAY_MS;
  const most = Math.min(MOST_DAYS, LAST_DAY_AHEAD + 1 - ahead);
  const days = Math.min(draft.days, most);
  const name = person ? shownName(person) : "";
  const zone = deviceTimeZone();
  const act = useSave({
    stale: [matchesRead().queryKey],
    save: async ({ told, ...input }: MatchRequest & { told: boolean }, send) => {
      // 서버는 저장된 시간으로 찾는다. 창을 연 뒤 다른 기기에서 바꿨으면 알린 것과 달라진다.
      const people = await send("people/list", undefined).catch(() =>
        Promise.reject(stopped("UNREAD")),
      );
      const saved = people.find(({ id }) => id === input.id)?.settings?.hours;
      if (saved && hours && draftKey("", saved) !== draftKey("", hours))
        throw stopped("HOURS_CHANGED");
      // 묻고 읽는 사이에도 오늘의 남은 시각은 줄어든다.
      const left = startsAfter(new Date());
      if (!left) throw stopped("NOTHING");
      if (tellingOf(left) && !told) throw stopped("TELLING");
      return send("people/requestMatch", input);
    },
    onSaved: () =>
      onClose("부탁했어요. 답이 와도 알림은 오지 않으니 ‘약속’ 목록에서 확인해 주세요."),
    onFailed: (error) => {
      reload();
      report({ phone, onClose }, error, "request");
    },
  });
  /** 이 부탁으로 보일 수 있는 시작 시각의 수. 서버와 같은 계산이고, 내 달력만 비었다고 본다. */
  const startsAfter = (now: Date) => {
    if (!hours) return 0;
    const zoneDays = requestedDays(fromDay, days, hours.timeZone);
    const people = [{ hours, busy: [] }];
    return sharedStarts({ days: zoneDays, minutes: draft.minutes, now, people }).flat().length;
  };
  const minute = now.slice(0, 16);
  const starts = useMemo(
    () => startsAfter(new Date()),
    [hours, fromDay, days, draft.minutes, minute],
  );
  const tellingOf = (starts: number) =>
    starts > 0 && starts * 30 < TELLING_TIMES * draft.minutes
      ? `찾는 시간이 적어서 ${name} 님이 그때 내 일정을 절반 넘게 짐작할 수 있어요. 날을 넉넉히 늘리면 대개 덜 드러나요.`
      : "";
  // 끝나지 않은 부탁이 있으면 서버가 새 부탁을 받지 않는다.
  const open = (matches.data ?? []).some(
    ({ connectionId, state, expiresAt }) =>
      connectionId === person?.id &&
      state !== "booked" &&
      (state !== "closed" || Date.parse(expiresAt) > Date.now()),
  );
  return {
    /** 부탁의 목록을 아직 모르거나 이 기능이 없는 서버면 false다. */
    canAsk: matches.data !== undefined && person?.state === "connected",
    /** 지금 부탁할 수 없는 까닭. 있으면 단추를 끈다. */
    blocked: open
      ? "이 사람과 주고받는 약속 부탁이 있어요. 이 창을 닫고 ‘약속’ 목록에서 이어 주세요."
      : unsaved
        ? "고친 설정을 먼저 저장해 주세요. 저장한 요일과 시간으로 찾아요."
        : "",
    asking,
    start: () => setAsking(true),
    busy: act.pending,
    fields: [
      {
        key: "from",
        label: "첫날",
        value: fromDay,
        choices: Array.from({ length: LAST_DAY_AHEAD + 2 - FEWEST_DAYS }, (_, after) => {
          const key = daysAfter(today, after);
          return { key, label: `${["오늘 ", "내일 "][after] ?? ""}${dayText(key)}` };
        }),
        onChange: (next: string) => setDraft({ ...draft, fromDay: next }),
      },
      {
        key: "days",
        label: "며칠 동안",
        value: String(days),
        choices: Array.from({ length: most + 1 - FEWEST_DAYS }, (_, index) => {
          const count = index + FEWEST_DAYS;
          return { key: String(count), label: count === 1 ? "하루만" : `${count}일` };
        }),
        onChange: (next: string) => setDraft({ ...draft, days: Number(next) }),
      },
      {
        key: "minutes",
        label: "약속 길이",
        value: String(draft.minutes),
        choices: LENGTHS.map((minutes) => ({ key: String(minutes), label: lengthText(minutes) })),
        onChange: (next: string) => setDraft({ ...draft, minutes: Number(next) }),
      },
    ],
    range: `${daysText(fromDay, days)}, 내가 연결에 정한 ${hours ? hoursText(hours) : ""} 안에서 찾아요.${
      hours && zone && zone !== hours.timeZone
        ? ` 날짜는 연결에 정한 ${hours.timeZone}, 고르는 시각은 이 폰의 ${zone} 시간대로 보여요.`
        : ""
    }`,
    shows: `부탁하면 ${name} 님에게 내 달력의 빈 시간이 몇 개 보여요. 일정의 제목과 내용은 보이지 않지만, 달력이 거의 차 있으면 언제 바쁜지 대부분 짐작할 수 있어요.`,
    telling: tellingOf(starts),
    /** 찾을 시각이 하나도 없는 까닭. 부탁하면 하루 횟수만 줄어서 단추를 끈다. */
    nothing: starts ? "" : NOTHING,
    notes: `이틀 안에 이 사람의 부탁을 거절했다면, 지금 부탁할 때 상대가 거절한 것을 알 수 있어요.\n${LIMITS}`,
    submit: () => {
      const input = { id: person!.id, fromDay, days, minutes: draft.minutes } as MatchRequest;
      const telling = tellingOf(startsAfter(new Date()));
      const run = () => act.run({ ...input, told: telling !== "" });
      if (!telling) return run();
      question({ title: "이대로 부탁할까요?", body: telling, action: "부탁하기" }, run);
    },
  };
}
