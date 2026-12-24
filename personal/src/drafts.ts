import { Problem } from "./domain";
import { today } from "./frequency";
import { setting, storeSetting } from "./settings";
import type { Store } from "./store";

/** 메일에 쓸 초안. who는 받는 이다. job이 있으면 쓰는 중이고, 부탁한 때(drafted)만 있고 job도 reply도 없으면 쓰지 못한 것이다. */
export type Drafted = {
  who: string;
  title: string;
  job: string | null;
  reply: string | null;
  drafted: number | null;
};
/** 초안의 상한. 하루에 맡기는 횟수와, 받아들이는 글의 길이다. 횟수는 답장 초안과 다시 묻는 글을 함께 센다. */
const draftsPerDay = 20;
const longestDraft = 1200;

export const oneLine = (title: string) => title.replace(/\s+/g, " ").trim();
/** 화면에 보일 초안. 받는 이가 여럿이거나 주소가 잘려 저장됐으면 to는 빈 글이다. */
export function draft({ who, title, job, reply, drafted }: Drafted) {
  const subject = oneLine(title);
  return {
    state: job ? "writing" : reply ? "ready" : drafted ? "failed" : "none",
    to: who.includes(" ") || who.length >= 95 ? "" : who,
    subject: !subject || /^re:/i.test(subject) ? subject : "Re: " + subject,
    text: reply ?? "",
    at: drafted ?? 0,
  };
}
/** 초안 쓰는 일을 맡기고 그 작업의 번호를 준다. */
export function askDraft(db: Store, now: number) {
  const { date } = today(db, now);
  const [day, count] = setting(db, "repliesAsked").split(" ");
  const asked = day === date ? Number(count) : 0;
  if (asked >= draftsPerDay)
    throw new Problem(
      `메일 초안은 하루에 ${draftsPerDay}번까지 쓸 수 있어요. 내일 다시 눌러 주세요.`,
    );
  storeSetting(db, "repliesAsked", `${date} ${asked + 1}`);
  return db.enqueue("home", "reply");
}
/** 모델이 쓴 초안을 부탁한 곳에 적는다. 비었거나 너무 길면 적지 않아, 쓰지 못한 것이 된다. */
export function saveDraft(db: Store, job: string, answer: string) {
  let reply;
  try {
    reply = JSON.parse(answer).reply.trim();
  } catch {}
  if (!reply || reply.length > longestDraft) return;
  db.write("UPDATE promise_replies SET text=? WHERE job=?", reply, job);
  db.write("UPDATE nudges SET reply=? WHERE job=?", reply, job);
}
