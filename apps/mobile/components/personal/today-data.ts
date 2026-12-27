import type { BirthdayDay } from "../../lib/phone-data/birthdays";
import type { Promises } from "./PromiseList";
import type { Payments } from "./RecurringPayments";
import type { WorkspaceData } from "./Workspace";

type Row = { id: string; title: string };
/** ask는 참가할지 물은 회의의 상태이고, link는 그 회의의 주소다. 옛 서버에는 없다. */
export type Note = {
  id: string;
  text: string;
  at: number;
  kind: string;
  ask?: string | null;
  link?: string | null;
};
export type Day = WorkspaceData & {
  today: string;
  nextCheck: number;
  enabled: boolean;
  interests: string;
  working: boolean;
  goals: (Row & { progress: number })[];
  tasks: (Row & { done: number; due: string })[];
  meetings: (Row & { created: number })[];
  holidays: { name: string; date: string }[];
  followups: (Row & { at: number; automatic: number })[];
  feed: Note[];
  /** 옛 서버에는 없다. */
  promises?: Promises;
  nudges?: Promises;
  payments?: Payments;
  birthdays?: BirthdayDay["birthdays"];
};
export type Save = (action: object, done?: () => void) => Promise<void>;

/** '오늘'의 "더 보기"에서 하나씩 여는 화면. 주소의 section 값과 제목이다. */
export const todayDetails = {
  library: "자료",
  ideas: "아이디어",
  work: "작업",
  memory: "기억",
  meetings: "최근 회의",
  notice: "비서가 알리는 방법",
};
export type TodayDetail = keyof typeof todayDetails;
export const isTodayDetail = (section: string | undefined): section is TodayDetail =>
  section !== undefined && Object.hasOwn(todayDetails, section);

export const when = (ms: number) =>
  new Date(ms).toLocaleString("ko-KR", {
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Seoul",
  });
export const monthDay = (date: string) =>
  `${Number(date.slice(5, 7))}월 ${Number(date.slice(8))}일`;

const noteTitles: Record<string, string> = {
  reminder: "다시 확인",
  error: "확인 필요",
  connection: "연결 끊김",
  morning: "아침 브리핑",
  meeting: "회의 전 준비물",
  attend: "회의 참가",
};
/** 참가할지 묻는 카드에서 상태마다 보이는 말. */
export const askStates: Record<string, string> = {
  asked:
    "참가를 누르면 음성, 화면, 채팅 기록과 OpenAI 분석에 참가자 동의를 받았다고 확인하는 거예요. 시작할 때까지 답이 없으면 들어가지 않아요.",
  approved: "시작 시각에 들어가요. Meet에서 입장을 허용해 주세요.",
  joining: "참가를 요청하고 있어요.",
  done: "참가를 요청했어요. Meet에서 입장을 허용해 주세요.",
};
/** 카드의 제목과 까닭. 이름이 정해지지 않은 카드는 첫 문장이 제목이다. */
export function noteCard({ kind, text }: Note) {
  const title = noteTitles[kind];
  if (title) return { title, reason: text };
  const end = /[.!?](?=\s)|\n/.exec(text);
  const cut = end ? end.index + 1 : text.length;
  return { title: text.slice(0, cut).trim(), reason: text.slice(cut).trim() };
}

const quoted = 160;
/** 카드에 답할 때 비서의 입력 칸에 채우는 글. */
export function replyPrompt(note: Note): string {
  // 아침 브리핑에는 모델 회사로 보내지 않기로 한 생일과 결제가 있어 내용을 옮기지 않는다.
  if (note.kind === "morning") return `${when(note.at)} 아침 브리핑에 답할게요. `;
  const letters = Array.from(note.text.replace(/\s+/g, " ").trim());
  const text = letters.slice(0, quoted).join("") + (letters.length > quoted ? "…" : "");
  return `오늘 화면의 카드 “${text}”에 답할게요. `;
}
