import { today } from "./frequency";
import { setting, storeSetting } from "./settings";
import type { Store } from "./store";

/** 내가 보냈고 받은 편지함에서 답을 보지 못한 메일. id는 글이 아니라 메일의 고유 번호로 만든다. */
export type Unanswered = {
  id: string;
  to: string;
  title: string;
  excerpt: string;
  at: number;
};
/** since부터 until 전까지 보낸 메일을 묻는다. done은 다시 묻지 않을 메일의 id다. */
export type SentAsk = { since: number; until: number; done: string[] };

/** 보낸 날 뒤로 평일이 이만큼 지난 아침부터 묻는다. */
const weekdays = 3;
/** 처음 켠 날 옛 메일이 쏟아지지 않게 이보다 오래된 것은 묻지 않는다. */
const oldest = 10;
const notice =
  "내일부터 아침마다 보낸 메일도 살펴볼게요. 최근 10일 동안 주고받은 메일에서 아직 답이 없는 보낸 메일을 찾아 아침 브리핑에 적어요. 그 메일의 받는 사람과 제목, 앞부분은 비서가 쓰는 AI 모델 회사로 전달돼요. 원하지 않으면 메일 연결을 해제하거나 설정에서 아침 브리핑을 꺼 주세요.";

/** 오늘 아침에 살필 보낸 메일. 보낸 메일도 읽는다고 카드로 한 번 알리고 다음 날부터 읽는다. */
export function sentAsk(db: Store, now: number): SentAsk | undefined {
  const { date, at } = today(db, now);
  const told = setting(db, "sentNotice");
  if (!told)
    db.atomic(() => {
      storeSetting(db, "sentNotice", date);
      db.write(
        "INSERT INTO briefings(id,text,at,kind) VALUES('sent-mail',?,?,'notice')",
        notice,
        now,
      );
    });
  if (!told || told === date) return;
  let back = 0;
  for (let left = weekdays; left; back++)
    if (new Date(Date.parse(date) - back * 86_400_000).getUTCDay() % 6) left--;
  return {
    since: at(-24 * oldest),
    until: at(24 - 24 * back),
    done: db
      .all("SELECT substr(k,10) id FROM settings WHERE k LIKE 'sentDone/%'")
      .map((row) => row.id),
  };
}

/** 다시 묻지 않는다. 알렸거나, 답이 필요 없다고 골랐거나, 거른 메일이다. 메일의 글은 남기지 않는다. */
export function settleSent(db: Store, mails: Unanswered[], now: number) {
  for (const { id } of mails) storeSetting(db, "sentDone/" + id, String(now));
}
