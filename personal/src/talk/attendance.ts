import type { Attendee } from "../attendee";
import { canLeaveMeeting, meetLink, Problem } from "../domain";
import type { Store } from "../store";

/** 회의에 들어가고 나오는 일. 화면과 대화가 함께 쓴다. */
export function attendance({
  db,
  recorder,
  active,
  emit,
  ready,
}: {
  db: Store;
  recorder: Attendee;
  active: Set<string>;
  emit: () => void;
  ready: () => boolean;
}) {
  const activeMeetings = () =>
    db.all(
      "SELECT * FROM rooms WHERE kind='meet' AND status IN ('joining','waiting','joined','leaving')",
    );
  async function joinMeeting(
    url: string,
    title: string,
    host: boolean,
    replies: boolean,
    proactive: boolean,
    publicOffers: boolean,
  ) {
    if (!ready()) throw new Problem("회의 참가 서비스가 아직 준비 중이에요.");
    if (activeMeetings().length)
      throw new Problem("이미 참가 중인 회의가 있어요.");
    const id = db.createMeeting(title, host, replies, proactive, publicOffers);
    db.write("INSERT INTO meeting_links VALUES(?,?)", id, url);
    active.add(id);
    emit();
    try {
      const bot = await recorder
        .join({ sessionId: id, meetingUrl: url, proactive })
        .catch(() => recorder.find(id));
      if (!bot?.id) throw new Error("no bot");
      db.write("UPDATE rooms SET bot=? WHERE id=?", bot.id, id);
    } catch {
      db.status(
        id,
        "joining",
        "접수 여부를 확인 중이에요. 다시 신청하지 마세요.",
      );
    } finally {
      active.delete(id);
      emit();
    }
    return id;
  }
  async function leaveMeeting(r: any) {
    if (!r.bot || !canLeaveMeeting(r.status))
      throw new Problem("아직 나갈 수 없어요. 다시 확인해 주세요.");
    await recorder.leave(r.bot);
    db.write(
      "UPDATE rooms SET status='leaving' WHERE id=? AND status IN ('joining','waiting','joined')",
      r.id,
    );
  }
  /** 대화에서 부탁한 회의 참가. 링크를 보낸 것이 부탁이고, 들어가는 이름이 녹화 중임을 모두에게 알린다. */
  async function meeting(asked: { action?: unknown; link?: unknown }) {
    let [current] = activeMeetings();
    const already = asked.action === "join" && !!current;
    if (already) {
      const joined = db.one(
        "SELECT link FROM meeting_links WHERE room=?",
        current.id,
      );
      if (current.status === "leaving")
        throw new Problem(
          "앞 회의에서 나오는 중이에요. 잠시 뒤에 다시 부탁해 주세요.",
        );
      if (joined?.link !== meetLink(asked.link))
        throw new Problem(
          "이미 참가 중인 회의가 있어서 이 링크로는 들어가지 않았어요. 다른 회의라면 먼저 나가 달라고 해 주세요.",
        );
    } else if (asked.action === "join") {
      const link = meetLink(asked.link);
      const id = await joinMeeting(
        link,
        "Google Meet 회의",
        false,
        false,
        true,
        false,
      );
      current = db.room(id);
    } else if (asked.action === "leave") {
      if (!current) throw new Problem("지금 참가 중인 회의가 없어요.");
      await leaveMeeting(current);
      current = db.room(current.id);
      emit();
    }
    current ??= db.one(
      "SELECT * FROM rooms WHERE kind='meet' ORDER BY created DESC LIMIT 1",
    );
    const { title, status, error: problem } = current ?? {};
    return { meeting: current ? { title, status, problem } : null, already };
  }

  return { activeMeetings, joinMeeting, leaveMeeting, meeting };
}
