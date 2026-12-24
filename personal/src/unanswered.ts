import { noticed, today } from "./frequency";
import { setting, storeSetting } from "./settings";
import type { Store } from "./store";

/** 내가 보냈고 받은 편지함에서 답을 보지 못한 메일. id와 thread는 이 메일과 대화 첫 메일의 고유 번호로 만든다. */
export type Unanswered = {
  id: string;
  thread?: string;
  to: string;
  title: string;
  excerpt: string;
  at: number;
};
/**
 * since부터 until 전까지 보낸 메일 가운데 답을 보지 못한 것과, after부터 보낸 모든 메일을 묻는다.
 * done은 답이 없어도 다시 묻지 않을 메일의 id고, read는 after와 같은 때에 보낸 것 가운데 이미 읽은 메일의 id다.
 * told는 목록에 남은 메일이다. since보다 먼저 보낸 것도 답이 왔는지 본다.
 */
export type SentAsk = {
  since: number;
  until: number;
  done: string[];
  after: number;
  read: string[];
  told: { id: string; thread: string; at: number }[];
};
/** 약속을 찾으려고 여기까지 읽었다. ids는 마지막 때에 보낸 메일이다. 같은 때에 보낸 나머지는 다음에 읽는다. */
export type SentRead = { at: number; ids: string[] };
export const sentRead = (db: Store): SentRead =>
  JSON.parse(setting(db, "sentRead") || '{"at":0,"ids":[]}');
export const saveSentRead = (db: Store, read: SentRead) =>
  storeSetting(db, "sentRead", JSON.stringify(read));

/** 보낸 날 뒤로 평일이 이만큼 지난 아침부터 묻는다. */
const weekdays = 3;
/** 처음 켠 날 옛 메일이 쏟아지지 않게 이보다 오래된 것은 묻지 않는다. */
const oldest = 10;
const notice =
  "내일부터 아침마다 보낸 메일도 살펴볼게요. 아직 답이 없는 메일과, 메일에서 하겠다고 하신 일을 찾아 아침 브리핑에 적어요. 그 메일의 받는 사람과 제목, 글 일부는 비서가 쓰는 AI 모델 회사로 전달돼요. 하겠다고 하신 문장은 받는 사람, 제목과 함께 저장하고, 기한이 지나고 한 달쯤 뒤에 지워요. 브리핑에 적은 답 없는 메일은 받는 사람, 제목, 보낸 날을 2주 동안 저장해요. 원하지 않으면 메일 연결을 해제하거나 설정에서 아침 브리핑을 꺼 주세요.";

/** 평일 며칠이 지났지만 너무 오래되지는 않은 때. since부터 until 전까지다. */
export function waited(db: Store, now: number) {
  const { date, at } = today(db, now);
  let back = 0;
  for (let left = weekdays; left; back++)
    if (new Date(Date.parse(date) - back * 86_400_000).getUTCDay() % 6) left--;
  return { since: at(-24 * oldest), until: at(24 - 24 * back) };
}
/**
 * 오늘 아침에 살필 보낸 메일. 보낸 메일을 읽어 무엇을 하는지 카드로 한 번 알리고 다음 날부터 읽는다.
 * 알린 날에는 그날 0시까지 읽은 것으로 적어, 그 전의 메일에서는 약속을 찾지 않는다.
 */
export function sentAsk(db: Store, now: number): SentAsk | undefined {
  const start = today(db, now).at(0);
  const { at: after, ids: read } = sentRead(db);
  if (!after && !noticed(db, now))
    db.atomic(() => {
      saveSentRead(db, { at: start, ids: [] });
      db.write(
        "INSERT INTO briefings(id,text,at,kind) VALUES('sent-promises',?,?,'notice')",
        notice,
        now,
      );
    });
  if (!after || after === start) return;
  return {
    ...waited(db, now),
    after,
    read,
    told: db.all("SELECT id,thread,at FROM nudges"),
    done: db
      .all("SELECT substr(k,10) id FROM settings WHERE k LIKE 'sentDone/%'")
      .map((row) => row.id),
  };
}

/** 다시 묻지 않는다. 알렸거나, 답이 필요 없다고 골랐거나, 거른 메일이다. 메일의 글은 남기지 않는다. */
export function settleSent(db: Store, mails: Unanswered[], now: number) {
  for (const { id } of mails) storeSetting(db, "sentDone/" + id, String(now));
}
