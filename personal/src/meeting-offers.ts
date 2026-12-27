import { requestInChat, type ChatEvent } from "./attendee";
import { Problem } from "./domain";
import { addNote } from "./planner";
import { meetingReply } from "./replies";
import type { Store } from "./store";

const lifespan = 180_000;

// Disabling the channel drops the pending grants. Enabling it again must
// never make earlier captions, approvals or searches eligible for broadcast.
export function setPublicOffers(db: Store, room: string, enabled: boolean) {
  if (!enabled) {
    db.write("DELETE FROM offer_channels WHERE room=?", room);
    return;
  }
  if (
    !db.one(
      "SELECT 1 FROM caption_sessions c JOIN rooms r ON r.id=c.room WHERE r.id=? AND r.status IN ('joining','waiting','joined')",
      room,
    )
  )
    throw new Problem("자막을 사용하는 회의에서만 제안할 수 있어요.");
  db.write("INSERT OR IGNORE INTO offer_channels(room) VALUES(?)", room);
}

export function publicGrant(db: Store, job: string) {
  return db.one(
    "SELECT a.sender,a.room,a.number,r.owner,r.bot,r.checked FROM offer_grants a JOIN rooms r ON r.id=a.room WHERE a.job=? AND r.status='joined' AND r.bot IS NOT NULL",
    job,
  );
}

export function prepareQuestion(
  db: Store,
  room: string,
  job: string,
  now = Date.now(),
) {
  const offer = db.one(
    "SELECT id,text FROM messages WHERE room=? AND role='offer' AND source=?",
    room,
    "offer/" + job,
  );
  if (!offer) return null;
  const topic = meetingReply(offer.text, "brief", offer.text);
  if (
    !topic ||
    topic.length > 64 ||
    !/^[\p{L}\p{M}\p{N} -]+$/u.test(topic) ||
    /[A-Za-z0-9]{24,}/u.test(topic)
  )
    return null;
  const channel = db.one("SELECT * FROM offer_channels WHERE room=?", room);
  if (!channel || now - channel.attempted < 90_000) return null;
  if (
    channel.sent &&
    now - channel.sent < lifespan &&
    db.one(
      "SELECT 1 FROM messages WHERE id=? AND role='offer'",
      channel.message,
    )
  )
    return null;
  const n = db.one(
    "SELECT COUNT(*) n FROM messages WHERE room=? AND role IN ('offer','skipped','approved')",
    room,
  ).n;
  if (n < 1 || n > 8) return null;
  // Reserve before sending. A lost response is never retried or auto-approved.
  db.write(
    "UPDATE offer_channels SET message=?,number=?,attempted=?,sent=NULL WHERE room=?",
    offer.id,
    n,
    now,
    room,
  );
  return {
    id: offer.id,
    line: questionLine(topic),
  };
}

function questionLine(topic: string) {
  return "‘" + topic + "’에 대해 제가 찾아볼까요?";
}

export function openQuestion(db: Store, room: string, now = Date.now()) {
  return db.one(
    "SELECT c.message,c.number,c.sent,m.text FROM offer_channels c JOIN messages m ON m.id=c.message AND m.room=c.room JOIN rooms r ON r.id=c.room WHERE c.room=? AND c.sent BETWEEN ? AND ? AND m.role='offer' AND r.status='joined'",
    room,
    now - lifespan,
    now,
  );
}

// Keep only event IDs and timing for intervening conversation. The classifier
// sees the verified sender's reply and the single public topic, never the room.
export function captureTurn(
  db: Store,
  room: string,
  msg: ChatEvent,
  verified: boolean,
  addressed: boolean,
) {
  const now = Date.now(),
    question = openQuestion(db, room, now);
  if (
    !question ||
    !msg.id ||
    !Number.isSafeInteger(msg.timestamp_ms) ||
    msg.timestamp_ms < question.sent ||
    msg.timestamp_ms > now + 5000 ||
    typeof msg.text !== "string" ||
    !msg.text.trim()
  )
    return false;
  const event = room + "/" + msg.id;
  if (db.one("SELECT 1 FROM offer_turns WHERE event=?", event)) return true;
  const prior = db.one(
    "SELECT COUNT(*) n, COALESCE(SUM(candidate),0) seen FROM offer_turns WHERE message=?",
    question.message,
  );
  // A copy of the outgoing question can appear as a bot chat event.
  if (
    !verified &&
    !addressed &&
    msg.text.trim() === questionLine(question.text)
  )
    return true;
  const candidate =
    verified &&
    msg.text.length <= 500 &&
    prior.seen < 5 &&
    db.one("SELECT count(*) n FROM jobs").n < 24;
  if (!candidate && addressed) return false;
  return db.atomic(() => {
    db.write(
      "INSERT INTO offer_turns(event,message,at,candidate) VALUES (?,?,?,?)",
      event,
      question.message,
      msg.timestamp_ms,
      Number(candidate),
    );
    if (!candidate) return true;
    const job = db.enqueue(
      room,
      "intent",
      JSON.stringify({
        topic: question.text,
        reply: msg.text,
        addressed,
        direct: prior.n === 0 && msg.timestamp_ms - question.sent <= 30000,
      }),
    );
    db.write("UPDATE offer_turns SET job=? WHERE event=?", job, event);
    db.write(
      "INSERT INTO offer_grants(job,room,sender,number) VALUES(?,?,?,?)",
      job,
      room,
      msg.sender_uuid,
      question.number,
    );
    return true;
  });
}

// Recheck the live question after inference, including revocation and newer
// corrections. The model cannot substitute another search query or sender.
export function resolveTurn(
  db: Store,
  job: { id: string; room: string; request: string },
  choice: string,
) {
  const turn = db.one(
    "SELECT t.event,t.at,t.message,g.sender,c.sent,m.text,c.number FROM offer_turns t JOIN offer_grants g ON g.job=t.job JOIN offer_channels c ON g.room=c.room AND t.message=c.message JOIN messages m ON m.id=t.message JOIN rooms r ON r.id=c.room WHERE t.job=? AND c.room=? AND r.owner=g.sender AND r.status='joined' AND m.role='offer' AND c.sent BETWEEN ? AND t.at",
    job.id,
    job.room,
    Date.now() - lifespan,
  );
  if (!turn) return;
  const context = JSON.parse(job.request);
  if (choice === "request" && context.addressed) {
    return turn.event as string;
  }
  if (
    db.one(
      "SELECT 1 FROM offer_turns WHERE message=? AND candidate=1 AND event!=? AND at>=?",
      turn.message,
      turn.event,
      turn.at,
    )
  )
    return;
  if (
    choice === "agree" &&
    (!context.direct ||
      db.one(
        "SELECT 1 FROM offer_turns WHERE message=? AND event!=? AND at<=?",
        turn.message,
        turn.event,
        turn.at,
      ))
  )
    return;
  if (!["agree", "search", "private", "decline"].includes(choice)) return;
  const accept = choice !== "decline";
  if (accept && db.one("SELECT count(*) n FROM jobs").n >= 25) return;
  db.write(
    "UPDATE messages SET role=? WHERE id=?",
    accept ? "approved" : "skipped",
    turn.message,
  );
  if (accept) {
    const next = db.enqueue(job.room, "research", turn.text);
    const plain =
      requestInChat({
        id: turn.event,
        text: context.reply,
        sender_uuid: turn.sender,
        sender_name: "",
        timestamp_ms: turn.at,
      })?.text ?? context.reply;
    if (choice !== "private" && meetingReply(plain, "ack", null))
      db.write(
        "INSERT INTO offer_grants(job,room,sender,number) VALUES(?,?,?,?)",
        next,
        job.room,
        turn.sender,
        turn.number,
      );
  }
}

const mostTopics = 3;

/** 찾아볼지 물어도 되는 주제. 주소나 연락처처럼 보이는 것과 이 회의에서 이미 물은 것은 묻지 않는다. */
export function mayOffer(db: Store, room: string, topic: string) {
  return (
    !!topic &&
    topic !== "-" &&
    topic.length <= 120 &&
    !/[\r\n@<>]|https?:|www\.|(?:\d[ ().-]*){7}/iu.test(topic) &&
    !db.one(
      "SELECT 1 FROM messages WHERE room=? AND role IN ('offer','skipped','approved') AND text=?",
      room,
      topic,
    )
  );
}

/** 회의를 지우면 오늘 화면과 비서 대화에 옮겨 적은 제목과 안건도 지운다. */
export function forgetResearchOffer(db: Store, room: string) {
  // 카드 번호가 "research/"로 시작하던 때 만든 것도 지운다.
  db.write("DELETE FROM briefings WHERE id IN (?,?)", room, "research/" + room);
  db.write(
    "DELETE FROM messages WHERE room='home' AND source=?",
    "research/" + room,
  );
}

/**
 * 회의록이 나오면 결론이 안 난 안건을 조사할지 묻는다. 버튼은 회의 화면에 있고, 오늘 화면과 비서 대화에는
 * 회의마다 한 번만 알린다. 사용자가 누르기 전에는 검색하지 않는다.
 */
export function offerResearch(db: Store, room: string, topics: unknown) {
  const { title, kind } = db.room(room);
  if (kind === "sample" || !Array.isArray(topics)) return;
  const offered: string[] = [];
  for (const topic of topics) {
    if (typeof topic !== "string" || offered.length === mostTopics) continue;
    const value = topic.trim();
    if (!mayOffer(db, room, value)) continue;
    db.add(room, "offer", value, `offer/${room}/${value}`);
    offered.push(value);
  }
  if (!offered.length) return;
  const list = offered.map((topic) => `‘${topic}’`).join(", ");
  const text = `${title} 회의록을 정리했어요. 결론이 안 난 ${list}, 제가 조사해서 정리해 드릴까요? 회의 기록에서 ‘비공개로 조사’를 누르면 시작해요.`;
  addNote(db, room, text, Date.now(), "suggestion");
  db.add("home", "assistant", text, "research/" + room);
}
