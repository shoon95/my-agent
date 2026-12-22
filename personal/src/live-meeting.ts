import { createHash } from "node:crypto";
import type { Attendee } from "./attendee";
import type { Store } from "./store";

// Attendee returns a time-ordered list. Updates include revisions of earlier
// captions. Keep the recent context, not the full meeting or speaker identities.
export function captionWindow(rows: unknown, now: number) {
  if (!Array.isArray(rows)) throw Error("transcript");
  const text = rows
    .flatMap((r) => {
      const line = r?.transcription?.transcript;
      if (
        typeof line !== "string" ||
        !Number.isFinite(r.timestamp_ms) ||
        r.timestamp_ms + (Number(r.duration_ms) || 0) < now - 90000 ||
        r.timestamp_ms > now + 5000
      )
        return [];
      return [line.trim()];
    })
    .filter(Boolean)
    .slice(-30)
    .join("\n")
    .slice(-3200);
  return text;
}

export async function checkCaptions(
  db: Store,
  client: Attendee,
  room: string,
  bot: string,
  now = Date.now(),
) {
  const state = db.one("SELECT * FROM caption_sessions WHERE room=?", room);
  if (!state || now - state.polled < 9000) return false;
  db.write("UPDATE caption_sessions SET polled=? WHERE room=?", now, room);
  let text;
  try {
    const since = new Date(now - 100000).toISOString();
    text = captionWindow(
      await client.api(
        client.path(bot) +
          "/transcript?updated_after=" +
          encodeURIComponent(since),
      ),
      now,
    );
  } catch {
    db.write("UPDATE caption_sessions SET signal='error' WHERE room=?", room);
    return state.signal !== "error";
  }
  if (
    !db.one(
      "SELECT 1 FROM caption_sessions c JOIN rooms r ON c.room=r.id WHERE r.id=? AND r.status='joined'",
      room,
    )
  )
    return false;
  const signal = text ? "active" : "waiting";
  const changed = state.signal !== signal;
  if (changed)
    db.write("UPDATE caption_sessions SET signal=? WHERE room=?", signal, room);
  if (
    !text ||
    now - state.evaluated < 40000 ||
    db.one("SELECT 1 FROM jobs WHERE kind='listen' AND room=?", room)
  )
    return changed;
  // An older line rolling out of the window isn't new speech.
  const last = text.slice(text.lastIndexOf("\n") + 1);
  const digest = createHash("sha256").update(last).digest("hex");
  if (digest === state.digest) return changed;
  const previous = db
    .all(
      "SELECT text FROM messages WHERE room=? AND role IN ('offer','skipped','approved')",
      room,
    )
    .map((r) => r.text);
  if (previous.length >= 8 || db.one("SELECT count(*) n FROM jobs").n >= 20)
    return changed;
  db.atomic(() => {
    db.enqueue(room, "listen", JSON.stringify({ previous, captions: text }));
    db.write(
      "UPDATE caption_sessions SET evaluated=?,digest=? WHERE room=?",
      now,
      digest,
      room,
    );
  });
  return true;
}
