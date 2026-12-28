import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  readdirSync,
  statSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { randomUUID } from "node:crypto";
import { loginSettings } from "./login-settings";
import { PhoneDownload } from "./phone";
import { bindRakazo } from "./rakazo";
import { naverPages } from "./naver-page";
import { dashboard, planAction, reviewWithMail } from "./planner";
import { setting } from "./settings";
import { phoneSignals, settleCore } from "./notices";
import { Mailbox, deviceInput } from "./sources";
import { askMeetings, joinApproved, settleAsks } from "./meeting-asks";
import { mayTell, moveFrequency } from "./frequency";
import {
  googleSoon,
  readGoogle,
  readStarted,
  wholeDay,
} from "./google-calendar";
import { assistantSettings, changePlan } from "./talk/plan-by-talk";
import { prepareMeetings } from "./meeting-prep";
import { askedByOwner, readCalendar, readCore } from "./activity";
import {
  chiefContext,
  withCore,
  deferWork,
  closeWork,
  dropUnclaimed,
  inbox,
  pruneTransient,
} from "./continuity";
import {
  briefInstruction,
  prepareInstruction,
  newsInstruction,
  recoveryInstruction,
  requestInstruction,
  turnInstruction,
} from "./brief.prompt";
import { Store } from "./store";
import { meetingReply } from "./replies";
import {
  approval,
  clean,
  Problem,
  meetLink,
  extension,
  observe,
  limit,
  canLeaveMeeting,
  jobTime,
} from "./domain";
import { checkCaptions } from "./live-meeting";
import {
  forgetResearchOffer,
  openQuestion,
  prepareQuestion,
  publicGrant,
  setPublicOffers,
} from "./meeting-offers";
import {
  replyToOffer,
  listenForResearch,
  researchPublicTopic,
  researchInMeet,
} from "./live-meeting.prompt";
import { attendance } from "./talk/attendance";
import { Attendee, chats, currentHost, requestInChat } from "./attendee";

process.umask(0o077);
const root = resolve(process.env.AGENT_HOME || ".");
const code = resolve(process.env.AGENT_APP || ".");
const settings = loginSettings(root);
const data = join(root, "data");
const runtime = join(root, "sockets");
for (const dir of [data, runtime])
  mkdirSync(dir, { recursive: true, mode: 0o700 });
function respond(res: ServerResponse, data: any, code = 200) {
  res.writeHead(code, { "Content-Type": "application/json;charset=utf-8" });
  res.end(JSON.stringify(data));
}
async function body(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const piece of req) {
    length += piece.length;
    if (length > 400000) throw new Problem("요청이 너무 커요.");
    chunks.push(piece);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new Problem("요청 오류");
  }
}

const accountId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
function workspace(data: string, account: string, primary: boolean) {
  const workers = new Map<string, number>();
  const db = new Store(join(data, "personal.sqlite"));
  // 알림을 받는 폰마다 종류별로 마지막에 보낸 신호를 기억한다.
  const mailListeners = new Map<ServerResponse, Record<string, string>>();
  // 폰에는 요청 번호만 알린다. 메일 주소와 제목은 신호에 넣지 않는다.
  const mailKeyLine = (request: string) => "data: key:" + request + "\n\n";
  const mailbox = new Mailbox(
    db,
    data,
    account,
    join(code, "ops/inbox.py"),
    undefined,
    (request) => {
      for (const c of mailListeners.keys()) c.write(mailKeyLine(request));
    },
  );
  function day() {
    return { ...dashboard(db), mailbox: mailbox.status() };
  }
  const recorder = new Attendee(join(root, "attendee.key"));
  const listeners = new Set<ServerResponse>();

  const active = new Set<string>();
  const capturing = new Set<string>();
  const awaitingFile = new Map<string, number>();
  const media = (id: string) => join(data, id);
  const manifest = (id: string) =>
    JSON.parse(readFileSync(join(media(id), "manifest.json"), "utf8"));
  const fileTypes: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".jpg": "image/jpeg",
    ".mp3": "audio/mpeg",
  };
  let ready = false,
    uploading = false;
  function signal(phone: ServerResponse, settled = !mailbox.status().busy) {
    const sent = mailListeners.get(phone)!;
    for (const [kind, id] of phoneSignals(db, settled)) {
      const next = id ?? "clear";
      if (sent[kind] === next) continue;
      sent[kind] = next;
      phone.write("data: " + kind + next + "\n\n");
    }
  }
  function emit() {
    for (const c of mailListeners.keys()) signal(c);
    for (const client of listeners) client.write("data: change\n\n");
  }
  function live(name: string) {
    return (workers.get(name) || 0) > Date.now() - 30000;
  }
  function notifyWorker(name: string) {
    if (!["mac", "server"].includes(name)) throw new Problem("실행 장치 오류");
    const up = live(name);
    workers.set(name, Date.now());
    if (!up) emit();
  }
  async function file(res: ServerResponse, path: string) {
    if (!existsSync(path)) throw new Problem("파일을 찾을 수 없어요.");
    res.setHeader(
      "Content-Type",
      fileTypes[path.slice(path.lastIndexOf("."))] ||
        "application/octet-stream",
    );
    res.setHeader("Content-Length", statSync(path).size);
    await pipeline(createReadStream(path), res);
  }
  async function save(req: IncomingMessage, path: string) {
    if (Number(req.headers["content-length"]) > limit)
      throw new Problem("최대 2GB까지 올릴 수 있어요.");
    let n = 0;
    try {
      await pipeline(
        req,
        new Transform({
          transform(chunk, _, callback) {
            n += chunk.length;
            callback(
              n > limit ? new Problem("최대 2GB까지 올릴 수 있어요.") : null,
              chunk,
            );
          },
        }),
        createWriteStream(path, { flags: "wx", mode: 0o600 }),
      );
      if (!n) throw new Problem("파일이 비어 있어요.");
    } catch (e) {
      rmSync(path, { force: true });
      throw e;
    }
  }
  function purge(id: string, keepFrames = false) {
    if (!/^[a-f0-9-]{36}$/.test(id) || !existsSync(media(id))) return;
    if (!keepFrames) rmSync(media(id), { recursive: true, force: true });
    else
      for (const name of readdirSync(media(id)))
        if (!/^(manifest\.json|frame\d+\.jpg)$/.test(name))
          rmSync(join(media(id), name), { force: true, recursive: true });
  }
  function evidence(id: string) {
    if (!existsSync(join(media(id), "manifest.json"))) return [];
    const frames = new Map<string, number>();
    for (const part of manifest(id))
      for (const [time, name] of part.frames) frames.set(name, time);
    return [...frames].map(([name, time]) => ({ time, name }));
  }
  async function prepare(
    id: string,
    input: string,
    audioOnly: boolean,
    remove = true,
  ) {
    active.add(id);
    try {
      const args = [
        join(code, "ops/meeting.py"),
        input,
        "--prepare",
        media(id),
      ];
      if (audioOnly) args.push("--audio-only");
      await promisify(execFile)("/usr/bin/python3", args, { timeout: 3650000 });
      db.enqueue(id, "media");
    } catch {
      purge(id);
      db.status(
        id,
        "failed",
        "녹화 변환에 실패했어요. 2시간 이내의 음성이 있는 파일을 확인해 주세요.",
      );
    } finally {
      if (remove) rmSync(input, { force: true });
      active.delete(id);
      emit();
    }
  }
  function snapshot(id: string) {
    if (!db.one("SELECT id FROM rooms WHERE id=?", id)) id = "home";
    const current = db.room(id);
    return {
      rooms: db.list().map((r) => ({
        ...r,
        retryable:
          r.status === "failed" &&
          (existsSync(join(media(r.id), "manifest.json")) ||
            (r.kind === "meet" &&
              !!db.one(
                "SELECT 1 FROM rooms WHERE id=? AND erased=0 AND bot IS NOT NULL",
                r.id,
              ))),
        capturing: r.status === "joined" && capturing.has(r.id),
      })),
      phoneHost: primary ? process.env.AGENT_PUBLIC_HOST : undefined,
      selected: id,
      messages: db.all(
        "SELECT * FROM (SELECT * FROM messages WHERE room=? ORDER BY id DESC LIMIT 250) ORDER BY id",
        id,
      ),
      tasks: db.tasks(),
      suggestions: db.all("SELECT * FROM suggestions WHERE room=?", id),
      pending: db.all(
        "SELECT id,room,sender,text,at,senderId!='' AS linkable FROM inbox WHERE decision IS NULL ORDER BY at",
      ),
      jobs: db.all(
        "SELECT room,kind,worker,progress FROM jobs ORDER BY created",
      ),
      evidence: current.status === "ready" ? evidence(id) : [],
      ready,
      mac: live("mac"),
      server: live("server"),
    };
  }
  async function erase(r: any) {
    if (!r.bot || r.erased) return;
    try {
      await recorder.erase(r.bot);
      db.write("UPDATE rooms SET erased=1 WHERE id=?", r.id);
    } catch {}
  }
  const { activeMeetings, joinMeeting, leaveMeeting, meeting } = attendance({
    db,
    recorder,
    active,
    emit,
    ready: () => ready,
  });
  async function listen(r: any) {
    if (active.has(r.id)) return;
    active.add(r.id);
    try {
      if (!r.bot) {
        const previous = await recorder.find(r.id);
        if (!previous) {
          if (Date.now() - r.created > 60000) {
            db.status(
              r.id,
              "failed",
              "참가 요청을 확인할 수 없어요. 잠시 후 다시 시도해 주세요.",
            );
            emit();
          }
          return;
        }
        r.bot = previous.id;
        db.write("UPDATE rooms SET bot=? WHERE id=?", r.bot, r.id);
      }
      const bot = await recorder.status(r.bot);
      let status = observe(bot);
      let chatError = false;
      if (
        status === "joined" ||
        r.status === "joined" ||
        status === "processing" ||
        status === "leaving"
      ) {
        try {
          const now = Date.now();
          const batch = await chats(
            recorder,
            r.bot,
            Math.max(r.created - 60000, r.checked - 60000),
          );
          const acceptingTurns =
            bot.state === "joined_recording" &&
            bot.recording_state === "in_progress" &&
            r.status === "joined";
          const offered = acceptingTurns && openQuestion(db, r.id);
          const needHost =
            db.hasHostMode(r.id) &&
            batch.some(
              (m) =>
                (requestInChat(m) ||
                  (offered && m.timestamp_ms >= offered.sent)) &&
                !db.one(
                  "SELECT 1 FROM offer_turns WHERE event=?",
                  r.id + "/" + m.id,
                ) &&
                !db.one("SELECT 1 FROM inbox WHERE id=?", r.id + "/" + m.id),
            );
          const hostId = needHost ? await currentHost(recorder, r.bot) : null;
          if (db.ingest(r.id, batch, hostId, acceptingTurns)) emit();
          db.write("UPDATE rooms SET checked=? WHERE id=?", now, r.id);
        } catch {
          chatError = true;
        }
      }
      if (bot.state === "joined_recording_permission_denied") {
        await recorder.leave(r.bot);
        status = "leaving";
      }
      if (
        (r.status === "leaving" || db.room(r.id).status === "leaving") &&
        canLeaveMeeting(status)
      )
        status = "leaving";
      if (bot.state === "ended" && status === "leaving") {
        const start = awaitingFile.get(r.id) ?? Date.now();
        awaitingFile.set(r.id, start);
        if (Date.now() - start > 120000) {
          awaitingFile.delete(r.id);
          db.status(
            r.id,
            "failed",
            "녹화가 아직 준비되지 않았어요. 잠시 후 다시 시도해 주세요.",
          );
          emit();
          return;
        }
      } else awaitingFile.delete(r.id);
      const wasCapturing = capturing.has(r.id);
      if (
        status === "joined" &&
        bot.state === "joined_recording" &&
        bot.recording_state === "in_progress" &&
        !chatError
      )
        capturing.add(r.id);
      else capturing.delete(r.id);
      if (chatError && status === "joined") {
        db.status(r.id, status, "채팅을 다시 연결하고 있어요.");
        emit();
        return;
      }
      if (status === "joined" && capturing.has(r.id) && live("server")) {
        // Work on captions separately. An outage here must not block leave or chat.
        void checkCaptions(db, recorder, r.id, r.bot)
          .then((changed) => {
            if (changed) emit();
          })
          .catch(() => {});
      }
      if (!canLeaveMeeting(status)) db.stopCaptions(r.id);
      if (status === r.status && !r.error) {
        if (wasCapturing !== capturing.has(r.id)) emit();
        return;
      }
      const warning =
        status === "failed"
          ? "회의에 참가하지 못했어요. 링크와 입장 허용 여부를 확인해 주세요."
          : status === "ended"
            ? "분석할 녹화 없이 종료됐어요."
            : null;
      db.status(r.id, status, warning);
      emit();
      if (status === "processing") {
        const tmp = join(data, r.id + ".mp4");
        try {
          await save(await recorder.recording(r.bot), tmp);
          await prepare(r.id, tmp, false);
          if (db.room(r.id).status !== "failed") await erase(r);
        } catch {
          db.status(
            r.id,
            "failed",
            "녹화를 가져오지 못했어요. 다시 시도해 주세요.",
          );
          emit();
        }
      }
    } catch {
      capturing.delete(r.id);
      if (!r.error) {
        db.status(r.id, r.status, "참가 서비스에 다시 연결하고 있어요.");
        emit();
      }
    } finally {
      active.delete(r.id);
    }
  }
  async function action(b: any) {
    const id = clean(b.room || "home", 40),
      r = db.room(id);
    switch (b.action) {
      case "chat":
        db.chat(id, clean(b.text, 4000));
        break;
      case "sample": {
        const prior = db.one(
          "SELECT id FROM rooms WHERE kind='sample' AND status!='failed'",
        );
        if (prior) return prior.id;
        const sample = db.create("봄 행사 준비 · 예시", "sample", "processing");
        void prepare(sample, join(code, "demo/spring.mp4"), false, false);
        return sample;
      }
      case "join":
        approval(b.approved);
        return joinMeeting(
          meetLink(b.url),
          b.title ? clean(b.title, 70) : "Google Meet 회의",
          b.hostMode === true,
          b.publicReplies === true,
          b.proactive === true,
          b.publicOffers === true,
        );
      case "leave":
        await leaveMeeting(r);
        break;
      case "task":
        db.saveTask(
          b.text,
          b.date || "",
          b.suggestion ? clean(b.suggestion) : undefined,
          id,
        );
        break;
      case "dismiss":
        db.write(
          "DELETE FROM suggestions WHERE id=? AND room=?",
          clean(b.id),
          id,
        );
        break;
      case "done":
        db.finishTask(clean(b.id), b.done === true);
        break;
      case "forgetTask":
        db.write("DELETE FROM tasks WHERE id=?", clean(b.id));
        break;
      case "decide":
        if (!["ignore", "pair", "approve"].includes(b.choice))
          throw new Problem("승인 방법 오류");
        const item = clean(b.id);
        if (!db.one("SELECT 1 FROM inbox WHERE id=? AND room=?", item, id))
          throw new Problem("이 회의의 요청을 다시 확인해 주세요.");
        db.decide(item, b.choice);
        break;
      case "publicOffers":
        setPublicOffers(db, id, b.enabled === true);
        break;
      case "replies":
        db.setReplies(id, b.enabled === true);
        break;
      case "offer":
        if (!Number.isSafeInteger(b.id) || typeof b.accept !== "boolean")
          throw new Problem("제안을 다시 확인해 주세요.");
        db.resolveOffer(id, b.id, b.accept);
        break;
      case "stopCaptions":
        db.stopCaptions(id);
        break;
      case "unpair":
        db.disconnect(id);
        break;
      case "retry":
        if (r.status !== "failed") throw new Problem("이미 처리 중이에요.");
        if (existsSync(join(media(id), "manifest.json"))) {
          db.atomic(() => {
            db.enqueue(id, "media");
            db.status(id, "processing");
          });
        } else if (r.kind === "meet" && r.bot && !r.erased) {
          db.status(id, "leaving");
          void listen(db.room(id));
        } else throw new Problem("원본 파일을 다시 올려 주세요.");
        break;
      case "delete":
        if (
          active.has(id) ||
          db.one(
            "SELECT id FROM jobs WHERE room=? AND lease IS NOT NULL",
            id,
          ) ||
          canLeaveMeeting(r.status) ||
          r.status === "leaving"
        )
          throw new Problem("진행 중인 작업이 끝나면 삭제할 수 있어요.");
        if (id === "home") {
          db.atomic(() => {
            db.write("DELETE FROM messages WHERE room='home'");
            db.write("DELETE FROM jobs WHERE room='home'");
            db.write("DELETE FROM work_log WHERE room='home'");
          });
        } else {
          if (r.bot && !r.erased) {
            await erase(r);
            if (!db.room(id).erased)
              throw new Problem("서버의 원본 정리를 확인한 뒤 삭제해 주세요.");
          }
          db.atomic(() => {
            forgetResearchOffer(db, id);
            db.write("DELETE FROM rooms WHERE id=?", id);
          });
          purge(id);
        }
        return "home";
      default:
        throw new Problem("요청한 작업이 없어요.");
    }
    return id;
  }

  async function web(req: IncomingMessage, res: ServerResponse) {
    const origin = "http://127.0.0.1:18491";
    const nav =
      req.method === "GET" &&
      req.url === "/" &&
      req.headers["sec-fetch-mode"] === "navigate";
    if (
      req.headers.host !== "127.0.0.1:18491" ||
      (!nav &&
        ((req.headers.origin && req.headers.origin !== origin) ||
          (req.headers["sec-fetch-site"] &&
            !["same-origin", "none"].includes(
              String(req.headers["sec-fetch-site"]),
            ))))
    ) {
      return respond(res, { error: "접근할 수 없어요." }, 403);
    }
    const url = new URL(req.url || "/", origin),
      path = url.pathname;
    if (req.method === "GET") {
      if (path === "/mail-events" && req.headers["x-moa-mobile"] === "1") {
        if (mailListeners.size >= 12)
          return respond(res, { error: "연결이 너무 많아요." }, 429);
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "private, no-store",
          "X-Accel-Buffering": "no",
        });
        mailListeners.set(res, {});
        signal(res, false);
        // Bound even idle streams and recheck the session on each reconnect.
        // 끝낸 응답에 신호를 쓰면 서버가 멈추므로 목록에서 먼저 뺀다.
        const end = setTimeout(() => {
          mailListeners.delete(res);
          res.end();
        }, 240000);
        res.on("close", () => {
          clearTimeout(end);
          mailListeners.delete(res);
        });
        void mailbox
          .phoneConnected(
            (request) => res.write(mailKeyLine(request)),
            req.headers["x-moa-mail-key"] !== "0",
          )
          .then((checked) => {
            if (checked) emit();
          })
          .catch(() => console.warn("mail recheck"));
        signal(res);
        return;
      }
      if (path === "/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          Connection: "keep-alive",
        });
        res.write("retry: 2000\ndata: refresh\n\n");
        listeners.add(res);
        res.on("close", () => listeners.delete(res));
        return;
      }
      if (path === "/today") return respond(res, day());
      if (path === "/state") {
        const state = snapshot(
          clean(url.searchParams.get("room") || "home", 40),
        );
        if (req.headers["x-moa-mobile"] === "1") {
          const rooms = state.rooms.filter(
            (r) => r.kind === "meet" || r.kind === "upload",
          );
          if (url.searchParams.get("view") === "assistant") {
            // The owner explicitly opens a single record or the task list.
            // Never substitute personal chat if a meeting has been deleted.
            const selected =
              rooms.some((r) => r.id === state.selected) ||
              (url.searchParams.get("room") === "home" &&
                state.selected === "home")
                ? state.selected
                : "";
            const tasks = url.searchParams.get("room") === "tasks";
            const pending = state.pending.filter((p) =>
              rooms.some((r) => r.id === p.room),
            );
            return respond(res, {
              rooms,
              selected,
              ready: state.ready,
              server: state.server,
              mac: state.mac,
              tasks: tasks ? state.tasks : [],
              suggestions: selected ? state.suggestions : [],
              jobs: state.jobs.filter((j) => j.room === selected),
              pending: pending.filter((p) => p.room === selected).slice(0, 8),
              pendingRooms: Array.from(new Set(pending.map((p) => p.room))),
              messages: selected
                ? state.messages.map(({ id, role, text }) => ({
                    id,
                    role,
                    text,
                  }))
                : [],
            });
          }
          const selected = rooms.some((r) => r.id === state.selected)
            ? state.selected
            : "";
          return respond(res, {
            rooms,
            selected,
            ready: state.ready,
            messages: selected ? state.messages : [],
          });
        }
        return respond(res, state);
      }
      if (/^\/frame\/[a-f0-9-]{36}\/frame\d{5}\.jpg$/.test(path)) {
        const [, _, id, name] = path.split("/");
        if (db.room(id).status === "ready")
          return file(res, join(media(id), name));
      }
      if (["/", "/app.js", "/style.css"].includes(path))
        return file(
          res,
          join(code, "dist/public", path === "/" ? "index.html" : path),
        );
    }
    if (
      req.method === "POST" &&
      req.headers.origin === origin &&
      req.headers["x-personal"] === "1"
    ) {
      if (path === "/today") {
        const payload = await body(req);
        if (payload.action === "device") {
          deviceInput(db, payload);
          emit();
          return respond(res, { ok: true });
        }
        // 폰에 둔 비밀번호를 다루는 요청은 앱에서만 받는다.
        if (
          req.headers["x-moa-mobile"] !== "1" &&
          (payload.action === "lendMail" ||
            (payload.action === "attachMail" && payload.keep !== undefined) ||
            (payload.action === "checkMail" && payload.password !== undefined))
        )
          throw new Problem("휴대폰 앱에서만 할 수 있어요.");
        if (payload.action === "lendMail") {
          mailbox.lend(payload);
          return respond(res, { ok: true });
        }
        if (payload.action === "attachMail" || payload.action === "checkMail")
          await mailbox.check(payload).catch((e) => {
            // 실패한 확인도 연결이 끊긴 것을 새로 알게 할 수 있다.
            emit();
            throw e;
          });
        else if (payload.action === "disconnectMail") mailbox.disconnect();
        else planAction(db, payload);
        emit();
        return respond(res, day());
      }
      if (path === "/action") {
        const room = await action(await body(req));
        emit();
        return respond(res, { room });
      }
      if (path === "/upload") {
        approval(req.headers["x-approved"] === "yes");
        const title = clean(url.searchParams.get("file"), 255);
        const ext = extension(title);
        if (
          uploading ||
          db.one(
            "SELECT id FROM rooms WHERE status='processing' AND kind='upload'",
          )
        )
          throw new Problem("다른 파일을 처리 중이에요.");
        const tmp = join(data, randomUUID() + "." + ext);
        uploading = true;
        try {
          await save(req, tmp);
          const id = db.create(title.slice(0, 100), "upload", "processing");
          void prepare(
            id,
            tmp,
            ["mp3", "wav", "m4a"].includes(ext) ||
              url.searchParams.get("audio") === "1",
          );
          emit();
          return respond(res, { room: id });
        } finally {
          uploading = false;
        }
      }
    }
    respond(res, { error: "잘못된 경로" }, 404);
  }
  async function internal(
    req: IncomingMessage,
    res: ServerResponse,
    b: any,
    claimed?: ReturnType<Store["claim"]>,
  ) {
    const path = req.url;
    if (path === "/next") {
      const j = claimed;
      if (!j) return respond(res, {});
      emit();
      return respond(res, {
        ...j,
        recovery: j.attempt > 0 ? recoveryInstruction : undefined,
        instructions:
          j.kind === "prepare"
            ? prepareInstruction
            : j.kind === "news"
              ? newsInstruction
              : j.kind === "brief"
                ? briefInstruction
                : j.kind === "intent"
                  ? replyToOffer
                  : j.kind === "listen"
                    ? listenForResearch
                    : j.kind === "research"
                      ? j.context.sharedResearch
                        ? researchInMeet
                        : researchPublicTopic
                      : requestInstruction(j),
        parts: j.kind === "media" ? manifest(j.room) : undefined,
      });
    }
    const j = db.lease(clean(b.id), clean(b.lease));
    if (
      path === "/asset" &&
      j.kind === "media" &&
      /^(piece\d{3}\.mp3|frame\d{5}\.jpg)$/.test(b.name)
    )
      return file(res, join(media(j.room), b.name));
    if (path === "/mailfile" && j.kind === "chat" && j.room === "home") {
      // 다시 시도하면서 다른 첨부를 골라도 처음 고른 것만 연다.
      db.write("INSERT OR IGNORE INTO opened VALUES(?,?)", j.id, clean(b.file));
      const first = db.one("SELECT file FROM opened WHERE job=?", j.id);
      const found = await mailbox.open(first.file).catch((e) => {
        if (!(e instanceof Problem)) throw e;
        return { error: e.message };
      });
      // 받는 사이에 중지했으면 내용을 넘기지 않는다.
      db.lease(j.id, j.lease);
      return respond(res, found);
    }
    if (path === "/checkpoint" && j.kind === "media" && j.worker === "server") {
      if (
        !Number.isInteger(b.part) ||
        b.part < 0 ||
        b.part >= manifest(j.room).length
      )
        throw new Problem("회의 구간 오류");
      if (b.note !== undefined) {
        if (!Array.isArray(b.note?.items) || typeof b.note.summary !== "string")
          throw new Problem("회의 기록 오류");
        db.write(
          "INSERT OR IGNORE INTO media_notes VALUES(?,?,?)",
          j.id,
          b.part,
          clean(JSON.stringify(b.note), 90000),
        );
      }
      return respond(res, {
        note: JSON.parse(
          db.one(
            "SELECT note FROM media_notes WHERE job=? AND part=?",
            j.id,
            b.part,
          )?.note ?? "null",
        ),
      });
    }
    if (path === "/progress") {
      db.write(
        "UPDATE jobs SET expires=?,progress=? WHERE id=?",
        Date.now() + jobTime,
        clean(b.progress, 120),
        j.id,
      );
      db.write(
        "UPDATE work_log SET detail=? WHERE id=? AND state='running'",
        clean(b.progress, 120),
        j.id,
      );
      emit();
    } else if (path === "/finish") {
      const msg = clean(b.text, 90000);
      let line =
        !b.failed && j.kind === "draft"
          ? meetingReply(j.request, b.route, b.announcement)
          : null;
      // Refresh host identity before consuming the lease. Revocations while waiting
      // invalidate the reply job, even when the user subsequently opts back in.
      const r = db.room(j.room);
      const eligible =
        line &&
        r.bot &&
        capturing.has(j.room) &&
        db.one("SELECT 1 FROM reply_jobs WHERE job=?", j.id);
      const share =
        !b.failed &&
        capturing.has(j.room) &&
        (j.kind === "research" || j.kind === "listen" || j.kind === "intent");
      const host =
        (eligible || (share && j.kind !== "listen" && publicGrant(db, j.id))) &&
        db.hasHostMode(j.room)
          ? await currentHost(recorder, r.bot)
          : null;
      // Recheck after any host lookup. No await between this check, consuming
      // the grant and sending. A disabled/re-enabled channel has no old grants.
      const grant = share && publicGrant(db, j.id);
      let question = null;
      const fresh =
        grant &&
        grant.room === j.room &&
        grant.bot === r.bot &&
        capturing.has(j.room) &&
        Date.now() - grant.checked < 20000;
      const authorized =
        fresh &&
        grant.sender &&
        grant.sender === grant.owner &&
        (!db.hasHostMode(j.room) || host === grant.sender);
      const target = db.finish(
        j.id,
        j.lease,
        msg,
        !!b.failed,
        b.suggestions,
        authorized && j.kind === "intent" ? msg : undefined,
        b.recoverable === true,
        b.research,
      );
      if (
        fresh &&
        j.kind === "listen" &&
        b.route === "question" &&
        Date.now() - j.created < 60000
      ) {
        question = prepareQuestion(db, j.room, j.id);
        line = question?.line ?? null;
      }
      if (
        authorized &&
        j.kind === "research" &&
        Date.now() - j.created < 180000
      ) {
        const answer =
          b.route === "unconfirmed"
            ? "공개 자료에서 확실한 근거를 찾지 못했어요."
            : b.route === "references"
              ? "참고 기사를 정리했어요. 아직 사실 여부는 확인하지 못했어요."
              : b.route === "brief"
                ? meetingReply(j.request, "brief", b.announcement)
                : null;
        if (answer) line = answer;
      }
      const draftAllowed =
        eligible &&
        target &&
        target.bot === r.bot &&
        (!db.hasHostMode(j.room) || host === target.owner);
      if (line && capturing.has(j.room) && (draftAllowed || fresh)) {
        emit();
        // The completed job cannot be replayed. An uncertain response must never
        // cause a second post to the whole meeting.
        let sent = false;
        try {
          await recorder.sendMessage(r.bot, line);
          sent = true;
        } catch {}
        if (sent && question)
          db.write(
            "UPDATE offer_channels SET sent=? WHERE room=? AND message=?",
            Date.now(),
            j.room,
            question.id,
          );
        if (db.one("SELECT 1 FROM rooms WHERE id=?", j.room))
          db.add(
            j.room,
            sent ? "meet_reply" : "meet_uncertain",
            line,
            "meet/" + j.id,
          );
      }
      if (j.kind === "media" && db.room(j.room).status === "ready")
        purge(j.room, true);
      emit();
    } else throw new Problem("작업 오류");
    respond(res, { ok: true });
  }
  for (const r of db.all(
    "SELECT * FROM rooms WHERE status='processing' AND id NOT IN (SELECT room FROM jobs WHERE kind='media')",
  )) {
    purge(r.id);
    if (r.kind === "meet" && r.bot && !r.erased) {
      db.status(r.id, "leaving");
    } else {
      db.status(
        r.id,
        "failed",
        "서버가 재시작됐어요. 파일을 다시 올려 주세요.",
      );
    }
  }
  for (const f of readdirSync(data))
    if (/^[a-f0-9-]{36}\.[a-z0-9]{2,4}$/.test(f))
      rmSync(join(data, f), { force: true });
  let refreshing = false,
    lastCore = 0,
    lastPrune = 0;
  settleAsks(db);
  const google = readGoogle(root, code, account);
  // 자막 분석과 전체 채팅은 켜지 않는다. 카드에서 허락받은 것은 녹화와 끝난 뒤의 분석이다.
  const scheduled = {
    ready: () => ready,
    current: () => {
      const [room] = activeMeetings();
      if (!room) return;
      const joined = db.one(
        "SELECT link FROM meeting_links WHERE room=?",
        room.id,
      );
      return {
        room: room.id,
        link: joined?.link ?? null,
        leaving: room.status === "leaving",
      };
    },
    calendar: (withGoogle: boolean) =>
      readStarted(
        () => readCore(root, code, account),
        withGoogle ? google : undefined,
      ),
    join: (link: string, title: string) =>
      joinMeeting(link, title, false, false, false, false),
  };
  const soon = googleSoon(google);
  async function syncCore(now: number) {
    if (!accountId.test(account) || refreshing || now - lastCore < 55000)
      return;
    refreshing = true;
    try {
      const core = await readCore(root, code, account);
      if (settleCore(db, core)) emit();
      const prepare = mayTell(db, "meeting", now);
      const wanted = prepare || mayTell(db, "attend", now);
      const { prep, meetings } = soon(now, core?.google ?? [], wanted);
      const events = prepare ? prep : [];
      if (prepareMeetings(db, mailbox.status(), core?.upcoming, events)) emit();
      if (askMeetings(db, core?.upcoming, meetings)) emit();
    } catch {
      console.warn("private activity sync unavailable");
    } finally {
      refreshing = false;
      lastCore = Date.now();
    }
  }
  async function refresh() {
    const available = await recorder.available();
    if (ready !== available) {
      ready = available;
      emit();
    }
    const now = Date.now();
    if (now - lastPrune >= 60000) {
      pruneTransient(db, now);
      lastPrune = now;
    }
    await syncCore(now);
    if (await joinApproved(db, scheduled)) emit();
    // 방해 금지가 끝나면 미뤄 둔 알림을 보낸다.
    for (const phone of mailListeners.keys()) signal(phone);
    const calendar = wholeDay(readCalendar(root, code, account), google);
    if (await reviewWithMail(db, mailbox, now, calendar)) emit();
    for (const [k] of workers)
      if (!live(k)) {
        workers.delete(k);
        emit();
      }
    // A stale caption check should never delay live requests after reconnect.
    if (dropUnclaimed(db, Date.now())) emit();
    for (const j of db.all("SELECT * FROM jobs WHERE expires<?", Date.now())) {
      db.atomic(() => {
        if (deferWork(db, j, now)) return;
        closeWork(db, j, true);
        if (j.kind === "media")
          db.status(
            j.room,
            "failed",
            "분석 연결이 끊어졌어요. 다시 시도해 주세요.",
          );
        else if (!["listen", "brief", "reply", "travel"].includes(j.kind))
          db.add(
            j.room,
            "error",
            "답변 중 연결이 끊어졌어요. 다시 요청해 주세요.",
          );
        db.write("DELETE FROM jobs WHERE id=?", j.id);
      });
      emit();
    }
    for (const r of db.all(
      "SELECT * FROM rooms WHERE status IN ('ended','ready','failed') AND bot IS NOT NULL AND erased=0",
    )) {
      if (r.status !== "failed" || r.created < Date.now() - 86400000)
        await erase(r);
    }
    for (const r of db.all(
      "SELECT id FROM rooms WHERE status='failed' AND created<?",
      Date.now() - 86400000,
    ))
      purge(r.id);
  }
  void refresh().catch(() => console.warn("initial health"));
  setInterval(() => {
    void refresh().catch(() => console.warn("health"));
  }, 15000);
  setInterval(() => {
    for (const r of activeMeetings()) void listen(r);
  }, 4200);
  setInterval(() => {
    for (const r of listeners) r.write(": heartbeat\n\n");
    for (const r of mailListeners.keys()) r.write(": heartbeat\n\n");
  }, 20000);

  return {
    db,
    web,
    internal,
    notifyWorker,
    live,
    emit,
    account,
    mailbox,
    meeting,
  };
}
function bind(name: string, handler: ReturnType<typeof workspace>["web"]) {
  const socket = join(runtime, name + ".sock");
  rmSync(socket, { force: true });
  const serve = async (
    req: IncomingMessage,
    res: ServerResponse,
    embedded = false,
    route = handler,
  ) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors " +
        (embedded ? "'self'" : "'none'") +
        "; img-src 'self'",
    );
    res.setHeader("Referrer-Policy", "no-referrer");
    try {
      await route(req, res);
    } catch (e) {
      if (res.headersSent) return res.destroy();
      if (!(e instanceof Problem))
        console.warn("request", e instanceof Error ? e.name : "error");
      respond(
        res,
        {
          error:
            e instanceof Problem
              ? e.message
              : "처리하지 못했어요. 연결과 요청 내용을 확인해 주세요.",
        },
        400,
      );
    }
  };
  const publicHost = process.env.AGENT_PUBLIC_HOST;
  const phone = publicHost
    ? new PhoneDownload(
        publicHost,
        join(root, "release", "Agent.apk"),
        join(root, "installer-id"),
      )
    : undefined;
  const pages = naverPages(root, code);
  if (name === "web")
    bindRakazo(
      join(runtime, "core.sock"),
      join(root, "rakazo-owner"),
      (req, res) => void serve(req, res, true),
      18494,
      phone,
      settings,
      (id) => {
        const space = members.get(id);
        return space
          ? (req, res) => void serve(req, res, true, space.web)
          : undefined;
      },
      owner,
      pages,
    );
  if (name === "web" && publicHost)
    bindRakazo(
      { host: "127.0.0.1", port: 18498, publicHost },
      join(root, "rakazo-owner"),
      (req, res) => void serve(req, res, true),
      18494,
      phone,
      settings,
      (id) => {
        const space = members.get(id);
        return space
          ? (req, res) => void serve(req, res, true, space.web)
          : undefined;
      },
      owner,
      pages,
    );
  const server = createServer((req, res) => void serve(req, res));
  server.requestTimeout = 3600000;
  server.listen(socket);
}
const ownerFile = join(root, "rakazo-owner");
const owner = existsSync(ownerFile)
  ? readFileSync(ownerFile, "utf8").trim()
  : "";
if (owner && !accountId.test(owner)) throw Error("Invalid owner identity");
const main = workspace(data, owner, true);
const members = new Map<string, ReturnType<typeof workspace>>();
const memberFile = join(root, "assistant-members.json");
if (existsSync(memberFile)) {
  const permitted: unknown = JSON.parse(readFileSync(memberFile, "utf8"));
  if (!Array.isArray(permitted) || permitted.length > 40)
    throw Error("Invalid member list");
  for (const id of new Set(permitted)) {
    if (
      typeof id !== "string" ||
      !accountId.test(id) ||
      id === owner ||
      !accountId.test(owner)
    )
      throw Error("Invalid member identity");
    const dir = join(data, "members", id);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    members.set(id, workspace(dir, id, false));
  }
}
const spaces = [main, ...members.values()];
let cursor = 0;
async function dispatch(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== "POST") return respond(res, {}, 405);
  const b = await body(req);
  for (const space of spaces) space.notifyWorker(b.worker);
  if (req.url === "/next") {
    if (b.worker === "mac" && main.live("server")) return respond(res, {});
    for (let i = 0; i < spaces.length; i++) {
      const space = spaces[(cursor + i) % spaces.length];
      if (b.worker !== "server" && space !== main) continue;
      const claimed = space.db.claim(
        b.worker,
        Date.now(),
        b.interactiveOnly === true,
        b.backgroundBusy === true,
      );
      if (claimed) {
        cursor = (cursor + i + 1) % spaces.length;
        const { db, account } = space;
        const read = () => readCore(root, code, account, undefined, 2500);
        const job = await withCore(db, claimed, read);
        return job ? space.internal(req, res, b, job) : respond(res, {});
      }
    }
    return respond(res, {});
  }
  const space = spaces.find((space) =>
    space.db.one(
      "SELECT 1 FROM jobs WHERE id=? AND lease=?",
      clean(b.id),
      clean(b.lease),
    ),
  );
  if (!space) throw new Problem("작업이 이미 종료되었어요.");
  return space.internal(req, res, b);
}
bind("web", main.web);
bind("worker", dispatch);
// 실행 하나가 폰과 메일 서버를 끝없이 부르지 못하게 한다.
const filesPerRun = 10;
const runsCounted = 500;
const filesByRun = new Map<string, number>();
async function handMailFile(
  res: ServerResponse,
  space: (typeof spaces)[number],
  request: { run: string; file?: unknown },
) {
  const { account, db, emit, mailbox } = space;
  const key = `${account} ${request.run}`;
  const files = (filesByRun.get(key) ?? 0) + 1;
  filesByRun.set(key, files);
  // 넘치면 가장 먼저 센 실행부터 잊는다.
  if (filesByRun.size > runsCounted)
    filesByRun.delete(filesByRun.keys().next().value!);
  try {
    if (files > filesPerRun)
      throw new Problem(
        "첨부는 한 번에 10개까지 열 수 있어요. 나머지는 다시 물어봐 주세요.",
      );
    const file = await mailbox.open(request.file, true);
    if (!("data" in file) || !inbox(db).linkChief) return respond(res, {}, 403);
    res.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "X-File-Name": encodeURIComponent(file.name),
      "X-Received-KST": file.receivedKST,
    });
    res.end(Buffer.from(file.data, "base64"));
  } catch (e) {
    if (!(e instanceof Problem)) throw e;
    respond(res, { problem: e.message }, 422);
  } finally {
    // 메일함이 바쁜 동안에는 폰에 연결 신호를 보내지 않는다.
    emit();
  }
}
// 봇이 만든 앱 비밀번호로 메일을 연결한다. 비밀번호는 서버에 보관하는 연결과 같은 곳에 암호화해 둔다.
async function connectMail(
  { db, emit, mailbox }: (typeof spaces)[number],
  request: Record<string, unknown>,
) {
  if (request.action === "connect") {
    const { mail, password, startChecks } = request;
    const before = mailbox.status().connected;
    try {
      try {
        await mailbox.check({ action: "attachMail", mail, password });
      } catch (e) {
        // 비밀번호를 보관한 뒤 첫 메일을 정리하다 실패했으면 연결은 된 것이다. 다음 확인에서 다시 읽는다.
        if (before || mailbox.connectedMail() !== mail) throw e;
      }
      // 메일 서버를 확인하는 동안 사용자가 연결을 끊었으면 꺼 둔 자동 확인도 그대로 둔다.
      if (startChecks === true && mailbox.status().connected)
        planAction(db, { action: "preferences", enabled: true });
    } finally {
      emit();
    }
  } else if (request.action !== "status")
    throw new Problem("요청한 작업을 찾지 못했어요.");
  const checks = setting(db, "proactive") !== "off";
  const mail = mailbox.connectedMail();
  return { connected: mail !== null, checks, mail };
}
if (accountId.test(owner)) {
  const folder = join(root, "assistant-link");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const socket = join(folder, "context.sock");
  rmSync(socket, { force: true });
  createServer(async (req, res) => {
    try {
      const paths = ["/turn", "/file", "/frequency", "/meeting", "/plan", "/mail"];
      if (req.method !== "POST" || !paths.includes(req.url!))
        return respond(res, {}, 404);
      const request = await body(req);
      if (
        typeof request.account !== "string" ||
        typeof request.run !== "string"
      )
        return respond(res, {}, 403);
      const space = spaces.find((s) => s.account === request.account);
      // 메일 연결은 개인 자료를 내주지 않으므로, 내 비서가 아닌 본인 봇도 할 수 있다.
      if (space && req.url === "/mail") {
        if (!(await askedByOwner(root, space.account, request.run)))
          return respond(res, {}, 403);
        try {
          return respond(res, await connectMail(space, request));
        } catch (e) {
          if (!(e instanceof Problem)) throw e;
          return respond(res, { problem: e.message }, 422);
        }
      }
      if (!space || !inbox(space.db).linkChief) return respond(res, {}, 403);
      const allowed = await readCore(root, code, space.account, request.run);
      if (!allowed || !inbox(space.db).linkChief) return respond(res, {}, 403);
      if (req.url === "/file") return await handMailFile(res, space, request);
      if (req.url === "/frequency") {
        const moved = moveFrequency(space.db, request.change, request.run);
        space.emit();
        return respond(res, moved);
      }
      if (req.url === "/meeting" || req.url === "/plan") {
        try {
          if (req.url === "/meeting")
            return respond(res, await space.meeting(request));
          const changed = changePlan(space.db, request);
          if (request.action !== "list") space.emit();
          return respond(res, changed);
        } catch (e) {
          if (!(e instanceof Problem)) throw e;
          return respond(res, { problem: e.message }, 422);
        }
      }
      const ctx = chiefContext(space.db);
      const combined = {
        ...ctx,
        settings: assistantSettings(space.db),
        conversations: allowed.messages.slice(0, 16),
        botMemory: allowed.memory,
        work: allowed.runs.slice(0, 12),
      };
      respond(res, { guidance: turnInstruction, data: combined });
    } catch {
      respond(res, {}, 503);
    }
  }).listen(socket);
}
