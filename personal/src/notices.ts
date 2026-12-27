import { randomUUID } from "node:crypto";
import { quietEnd } from "./frequency";
import { askNotice } from "./meeting-asks";
import { meetingNotice } from "./meeting-prep";
import { morningNotice } from "./morning";
import { tellOverlaps } from "./overlaps";
import { addNote, mailNotice } from "./planner";
import { setting, storeSetting } from "./settings";
import { tellTravel } from "./travel";
import {
  acceptActivity,
  type BrokenApp,
  type readCore,
  type QuietSetting,
} from "./activity";
import type { Store } from "./store";

// 연결이 끊겼다고 보는 기준은 모두 여기서 정한다.
export const outageRule = {
  // 되던 메일의 로그인이 거절되면 잠깐 뒤 다시 확인하고, 연달아 거절될 때만 바로 알린다.
  refusals: 2,
  refusalPause: 3000,
  // 메일 서버나 폰에 닿지 않는 것은 저절로 풀릴 수 있어 이만큼 이어질 때 알린다.
  patience: 24 * 60 * 60000,
};

// 연결 하나가 끊겨 있는 동안 한 줄이다. notice는 이미 알린 오늘 카드의 번호다.
export const noticeSchema = [
  "CREATE TABLE IF NOT EXISTS outages(source TEXT PRIMARY KEY, since INTEGER NOT NULL, notice TEXT)",
];

/** 끊긴 연결을 기록하고, patience만큼 이어졌으면 한 번만 알린다. */
export function reportOutage(
  db: Store,
  source: string,
  text: string,
  patience: number,
  now = Date.now(),
) {
  db.write(
    "INSERT OR IGNORE INTO outages(source,since) VALUES(?,?)",
    source,
    now,
  );
  const id = randomUUID();
  const told = db.write(
    "UPDATE outages SET notice=? WHERE source=? AND notice IS NULL AND since<=?",
    id,
    source,
    now - patience,
  ).changes;
  if (told) addNote(db, id, text, now, "connection");
  return !!told;
}

export function outageTold(db: Store, source: string) {
  return !!db.one("SELECT notice FROM outages WHERE source=?", source)?.notice;
}

/** 연결이 돌아왔거나 사용자가 해제했다. 다음에 끊기면 새로 알린다. */
export function endOutage(db: Store, source: string) {
  db.write(
    "DELETE FROM briefings WHERE id=(SELECT notice FROM outages WHERE source=?)",
    source,
  );
  return !!db.write("DELETE FROM outages WHERE source=?", source).changes;
}

/**
 * 본체에서 읽은 앱 상태에 맞춘다. 바뀐 것이 있으면 true. 본체가 답하지 않았으면 그대로 둔다.
 * 로그인이 끊긴 앱만 알리고, 알린 뒤에는 다른 오류로 바뀌어도 다시 될 때까지 같은 끊김이다.
 */
export function settleApps(
  db: Store,
  broken: BrokenApp[] | undefined,
  now = Date.now(),
) {
  if (!broken) return false;
  return db.atomic(() => {
    let changed = false;
    for (const { source } of db.all(
      "SELECT source FROM outages WHERE source LIKE 'app/%'",
    ))
      if (!broken.some((app) => "app/" + app.id === source))
        changed = endOutage(db, source) || changed;
    for (const app of broken.filter((app) => app.signedOut))
      changed =
        reportOutage(
          db,
          "app/" + app.id,
          app.name + " 로그인이 끊겨 비서가 쓸 수 없어요. 다시 연결해 주세요.",
          0,
          now,
        ) || changed;
    return changed;
  });
}

function connectionNotice(db: Store): string | null {
  return (
    db.one(
      "SELECT id FROM briefings WHERE kind='connection' AND dismissed=0 ORDER BY at DESC, rowid DESC LIMIT 1",
    )?.id ?? null
  );
}

/** 하루 안에 비서가 먼저 한 제안. 중요 메일은 따로 울리므로 뺀다. 횟수와 간격은 제안을 만들 때 이미 지켰다. */
function suggestionNotice(db: Store, now: number): string | null {
  if (setting(db, "proactive") === "off") return null;
  return (
    db.one(
      "SELECT id FROM briefings WHERE kind='suggestion' AND dismissed=0 AND at>=? AND id NOT IN (SELECT briefing FROM mail_notices) ORDER BY at DESC, rowid DESC LIMIT 1",
      now - 24 * 60 * 60000,
    )?.id ?? null
  );
}

/** 본체에서 읽은 방해 금지 시간과 시간대를 적어 둔다. 본체가 답하지 않는 동안에는 마지막 값을 쓴다. */
export function settleQuiet(
  db: Store,
  core: { quiet: QuietSetting | null; timezone?: string | null } | null,
) {
  if (!core) return;
  storeSetting(db, "quietHours", JSON.stringify(core.quiet ?? null));
  storeSetting(db, "timezone", core.timezone ?? "");
}
/** 본체에서 읽은 것을 받아들인다. 화면에 보이는 것이 달라졌으면 true다. */
export function settleCore(
  db: Store,
  core: Awaited<ReturnType<typeof readCore>>,
) {
  settleQuiet(db, core);
  if (core?.runsMark) storeSetting(db, "runsMark", core.runsMark);
  const settled = settleApps(db, core?.broken);
  const told = tellOverlaps(db, core?.upcoming);
  const late = tellTravel(db, core);
  return acceptActivity(db, core) || settled || told || late;
}

/**
 * 폰에 보낼 신호. 종류와 번호만 있고 이름, 주소, 내용은 없다. 문구와 여는 화면은 앱이 정한다.
 * 중요 메일은 옛 앱도 읽도록 종류를 붙이지 않는다. 새 종류는 앱의 NoticeKind에도 넣는다.
 * 메일을 확인하는 동안(settled=false)에는 곧 바뀔 연결 상태를 보내지 않는다. 오래 꺼졌던 폰이
 * 돌아오면 바로 다시 확인하므로, 지난 끊김으로 울렸다가 사라지는 일을 막는다.
 * 방해 금지 시간에는 거두는 신호만 보내고, 새 알림은 끝난 뒤에 보낸다. 봇의 일이 바뀌었다는 번호(runs)는 알림이
 * 아니라 확인하라는 말이라 밤에도 보낸다. 폰이 그때그때 확인해 미뤄 두고, 끝나면 하나로 묶어 알린다.
 */
export function phoneSignals(db: Store, settled: boolean, now = new Date()) {
  const signals: [prefix: string, id: string | null][] = [["", mailNotice(db)]];
  if (settled) signals.push(["connection:", connectionNotice(db)]);
  signals.push(["suggestion:", suggestionNotice(db, now.getTime())]);
  signals.push(["meeting:", meetingNotice(db, now.getTime())]);
  signals.push(["attend:", askNotice(db, now.getTime())]);
  signals.push(["morning:", morningNotice(db, now.getTime())]);
  const mark = setting(db, "runsMark");
  if (mark) signals.push(["runs:", mark]);
  return quietEnd(db, now)
    ? signals.filter(([kind, id]) => !id || kind === "runs:")
    : signals;
}
