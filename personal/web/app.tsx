import React, { useState, useEffect, useRef, useCallback } from "react";
import { LoginSettings } from "./LoginSettings";
import { Today } from "./Today";
import { KeyRound } from "lucide-react";
import { Phone } from "./Phone";
import { Transfer } from "./Transfer";
import { createRoot } from "react-dom/client";
import Markdown from "react-markdown";
import gfm from "remark-gfm";
import {
  ArrowUp,
  ArrowDownToLine,
  AudioLines,
  ChevronRight,
  ChevronLeft,
  Video,
  Plus,
  Trash2,
  CircleCheckBig,
  MessageCircle,
  PanelLeft,
  Sun,
  Moon,
  X,
  Paperclip,
  Check,
  Play,
  FolderClosed,
  Copy,
  Ellipsis,
  LoaderCircle,
  ClipboardList,
  Smartphone,
} from "lucide-react";
import { Button as B } from "../../packages/ui-web/src/components/ui/button";
import {
  meetingPlatformNames,
  transcriptTime,
} from "../../packages/core/src/meetings/meeting-display";
import {
  formatTimeSeparator,
  needsTimeSeparator,
} from "../../packages/core/src/messages/time-separators";
import { UI_APPEARANCE_STORAGE_KEY } from "../../packages/ui-tokens/src/index";

const empty = {
  rooms: [],
  messages: [],
  pending: [],
  tasks: [],
  jobs: [],
  evidence: [],
  selected: "home",
};
const status: Record<string, string> = {
  joining: "입장 요청 중",
  waiting: "입장 허용 대기",
  joined: "회의 참가 중",
  leaving: "퇴장 및 녹화 정리 중",
  processing: "녹화 처리 중",
  ready: "회의록 완성",
  failed: "확인 필요",
  ended: "회의 종료",
};
const date = (n: number) =>
  new Date(n).toLocaleDateString("ko-KR", { month: "long", day: "numeric" });
const time = (n: number) =>
  new Date(n).toLocaleTimeString("ko-KR", {
    hour: "numeric",
    minute: "2-digit",
  });
const web = (path: string, init?: RequestInit) =>
  fetch("." + path, init).then(async (res) => {
    const result = await res.json();
    if (!res.ok) throw new Error(result.error);
    return result;
  });
function Mark({ big = false }) {
  return (
    <svg
      className={big ? "mark big" : "mark"}
      viewBox="0 0 80 72"
      aria-hidden="true"
    >
      <g transform="rotate(-7 40 38)">
        <path
          d="M12 24C15 10 28 8 39 17C52 4 66 11 68 27L73 47C77 66 58 66 40 65C19 65 3 63 7 46Z"
          fill="currentColor"
        />
        <ellipse cx="30" cy="40" rx="3.8" ry="6" fill="white" />
        <ellipse cx="52" cy="40" rx="3.8" ry="6" fill="white" />
        <path
          d="M37 48Q41 52 45 48"
          fill="none"
          stroke="white"
          strokeWidth="2.8"
          strokeLinecap="round"
        />
      </g>
    </svg>
  );
}
function Contents({ text, links = false }: { text: string; links?: boolean }) {
  return (
    <div className="markdown">
      <Markdown
        remarkPlugins={[gfm]}
        skipHtml
        components={{
          img: () => null,
          a: ({ href, children }) =>
            links && href?.startsWith("https://") ? (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => {
                  if (!window.confirm("브라우저에서 열까요?\n" + href))
                    e.preventDefault();
                }}
              >
                {children}
              </a>
            ) : (
              <span>{children}</span>
            ),
          input: () => null,
          table: ({ children }) => (
            <div className="tablewrap">
              <table>{children}</table>
            </div>
          ),
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}
function Sheet({ title, close, children }: any) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={close}
      aria-label={title}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="inside">
        <div className="row">
          <h2>{title}</h2>
          <B size="icon" aria-label="닫기" onClick={close}>
            <X />
          </B>
        </div>
        {children}
      </div>
    </dialog>
  );
}
function App() {
  const [theme, change] = useState(
    localStorage.getItem(UI_APPEARANCE_STORAGE_KEY) ??
      (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"),
  );
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem(UI_APPEARANCE_STORAGE_KEY, theme);
  }, [theme]);
  const [state, set] = useState<any>(empty),
    [page, setPage] = useState(location.hash.slice(1) || "home");
  const [modal, show] = useState(""),
    [drawer, open] = useState(false),
    [text, edit] = useState(""),
    [task, setTask] = useState("");
  const [error, warn] = useState(""),
    [offline, lost] = useState(false),
    [busy, wait] = useState(false),
    [file, select] = useState<File | null>(null);
  const [proactive, setProactive] = useState(true);
  const [transfer, setTransfer] = useState("");
  const [suggestion, propose] = useState<any>(null);
  const [frame, zoom] = useState(""),
    [copied, copy] = useState(0);
  const cursor = useRef(0),
    ending = useRef<HTMLDivElement>(null),
    textarea = useRef<HTMLTextAreaElement>(null);
  const room = ["tasks", "library"].includes(page) ? "home" : page;
  const current = state.rooms.find((r: any) => r.id === room);
  const records = state.rooms.filter((r: any) => r.id !== "home");
  const jobs = state.jobs.filter((j: any) => j.room === room);
  const active = state.tasks.filter((t: any) => !t.done);
  const linked = state.mac || state.server,
    processing = jobs.some((j: any) => j.kind === "chat");
  const go = (dest: string) => {
    location.hash = dest;
    setPage(dest);
    open(false);
    edit("");
    warn("");
  };
  const refresh = useCallback(async () => {
    const v = ++cursor.current;
    try {
      const next = await web("/state?room=" + encodeURIComponent(room));
      if (v === cursor.current) {
        if (next.selected !== room) go(next.selected);
        set(next);
        lost(false);
      }
    } catch (e: any) {
      if (v === cursor.current) {
        if (e.message.includes("기록을 찾지")) go("home");
        else lost(true);
      }
    }
  }, [room]);
  useEffect(() => {
    const f = () => {
      setPage(location.hash.slice(1) || "home");
      edit("");
    };
    addEventListener("hashchange", f);
    return () => removeEventListener("hashchange", f);
  }, []);
  useEffect(() => {
    void refresh();
    const stream = new EventSource("./events");
    stream.onmessage = () => {
      void refresh();
      window.dispatchEvent(new Event("assistant-refresh"));
    };
    stream.onerror = () => lost(true);
    addEventListener("focus", refresh);
    return () => {
      cursor.current++;
      stream.close();
      removeEventListener("focus", refresh);
    };
  }, [refresh]);
  useEffect(() => {
    if (
      page === "home" ||
      (state.messages.length && state.messages.at(-1).role !== "notes")
    ) {
      const el = ending.current?.closest(".scroll");
      if (el) el.scrollTop = el.scrollHeight;
    }
  }, [state.messages.length, page]);
  const close = () => {
    show("");
    warn("");
    select(null);
    setTask("");
    propose(null);
    setTransfer("");
    setProactive(true);
  };
  async function run(action: string, args: any = {}, target?: string) {
    if (busy) return;
    wait(true);
    warn("");
    if (action === "done") cursor.current++;
    if (action === "done")
      set((s: any) => ({
        ...s,
        tasks: s.tasks.map((t: any) =>
          t.id === args.id ? { ...t, done: args.done ? 1 : 0 } : t,
        ),
      }));
    try {
      const result =
        action === "upload"
          ? await web(
              "/upload?file=" +
                encodeURIComponent(file!.name) +
                "&audio=" +
                (args.audio ? "1" : "0"),
              {
                method: "POST",
                headers: { "X-Personal": "1", "X-Approved": "yes" },
                body: file,
              },
            )
          : await web("/action", {
              method: "POST",
              headers: {
                "X-Personal": "1",
                "Content-Type": "application/json",
              },
              body: JSON.stringify({ action, room: target || room, ...args }),
            });
      if (action === "chat") edit("");
      if (action === "task") setTask("");
      close();
      if (target !== undefined) go(target || result.room);
      await refresh();
    } catch (e: any) {
      warn(e.message || "연결을 확인해 주세요.");
      if (action === "done") await refresh();
    } finally {
      wait(false);
    }
  }
  function send() {
    if (text.trim() && !busy && !processing)
      void run("chat", { text: text.trim() });
  }
  const composer = (
    <div className="composer">
      <textarea
        ref={textarea}
        value={text}
        onChange={(e) => edit(e.target.value)}
        rows={2}
        maxLength={4000}
        placeholder={
          room === "home" ? "모아에게 물어보세요" : "이 회의에 대해 물어보세요"
        }
        aria-label="메시지"
        onKeyDown={(e) => {
          if (
            e.key === "Enter" &&
            !e.shiftKey &&
            !e.nativeEvent.isComposing &&
            e.keyCode !== 229
          ) {
            e.preventDefault();
            send();
          }
        }}
      />
      <div className="row">
        <div className="line">
          <B className="small" onClick={() => show("upload")}>
            <Paperclip />
            녹화 파일
          </B>
          {room === "home" && (
            <B className="small" onClick={() => show("task")}>
              <Plus />할 일
            </B>
          )}
        </div>
        <B
          className="primary send"
          size="icon"
          disabled={!text.trim() || busy || processing}
          aria-label="보내기"
          onClick={send}
        >
          <ArrowUp />
        </B>
      </div>
    </div>
  );
  function row(r: any, compact = false) {
    return (
      <B
        className={
          "record " +
          (compact ? "compact " : "") +
          (r.id === page ? "selected" : "")
        }
        key={r.id}
        onClick={() => go(r.id)}
      >
        <span className="doc">
          {r.kind === "meet" ? <Video /> : <AudioLines />}
        </span>
        <span className="title">
          <b>{r.title}</b>
          {!compact && (
            <small>
              {date(r.created)} · {time(r.created)}　{status[r.status]}
            </small>
          )}
        </span>
        {!compact && <ChevronRight />}
      </B>
    );
  }
  const newTask = (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void run("task", {
          text: task,
          suggestion: suggestion?.id,
          date: new FormData(e.currentTarget).get("due"),
        });
      }}
    >
      <label>
        할 일
        <input
          autoFocus
          required
          maxLength={180}
          value={task}
          onChange={(e) => setTask(e.target.value)}
          placeholder="다음에 확인할 일"
        />
      </label>
      <label>
        기한 (선택)
        <input type="date" defaultValue={suggestion?.due || ""} name="due" />
      </label>
      <B className="primary wide" type="submit" disabled={busy || !task.trim()}>
        할 일에 추가
      </B>
    </form>
  );
  function meetingForm(upload: boolean) {
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          if (f.get("agree") !== "on") return;
          if (upload) {
            if (file)
              void run("upload", { audio: f.get("audio") === "on" }, "");
          } else
            void run(
              "join",
              {
                url: f.get("url"),
                title: f.get("title"),
                approved: true,
                hostMode: f.get("hostMode") === "on",
                proactive,
                publicOffers: proactive && f.get("publicOffers") === "on",
                publicReplies: f.get("publicReplies") === "on",
              },
              "",
            );
        }}
      >
        {upload ? (
          <>
            <label className="file">
              <ArrowDownToLine />
              {file ? file.name : "녹화 또는 음성 파일 선택"}
              <small>
                MP4, MOV, MKV, WebM, MP3, M4A, WAV · 최대 2GB / 2시간
              </small>
              <input
                type="file"
                required
                accept=".mp4,.mov,.mkv,.webm,.mp3,.wav,.m4a"
                onChange={(e) => select(e.target.files?.[0] || null)}
              />
            </label>
            <label className="check">
              <input type="checkbox" name="audio" />
              화면을 제외하고 음성만 분석
            </label>
          </>
        ) : (
          <>
            <label>
              Google Meet 링크
              <input
                type="url"
                name="url"
                required
                placeholder="https://meet.google.com/abc-defg-hij"
                autoFocus
              />
            </label>
            <label>
              회의 이름 (선택)
              <input
                name="title"
                maxLength={70}
                placeholder="예: 주간 기획 회의"
              />
            </label>
            <p className="hint">
              봇이 입장하면 음성, 화면과 채팅을 기록해요. 채팅에 <b>@비서</b>를
              붙이면 승인된 요청을 OpenAI로 보내 초안을 만들어요.
            </p>
            <label className="check">
              <input
                type="checkbox"
                name="proactive"
                checked={proactive}
                onChange={(e) => setProactive(e.target.checked)}
              />
              <span>
                조사할 내용 먼저 제안
                <small>
                  최근 한국어 자막을 OpenAI에 보내요. 승인한 주제만 공개 웹에서
                  검색해요. 근거가 부족하면 Google 뉴스에서 관련 기사를 찾아요.
                </small>
              </span>
            </label>
            {proactive && (
              <label className="check">
                <input type="checkbox" name="publicOffers" defaultChecked />
                <span>
                  Meet 전체 채팅에 먼저 제안
                  <small>
                    공개할 수 있는 주제만 짧게 물어봐요. 주최자 또는 연결된 내
                    채팅 답변을 OpenAI가 해석해요. “응, 찾아봐”라고 답하면
                    웹에서 확인하고 짧게 공유해요.
                  </small>
                </span>
              </label>
            )}
            <label className="check">
              <input type="checkbox" name="hostMode" />
              <span>
                내가 주최하는 회의입니다. 주최자의 @비서 요청을 첫 메시지부터
                최대 8건까지 자동으로 처리해요.
              </span>
            </label>
            <label className="check">
              <input type="checkbox" name="publicReplies" />
              <span>
                일반 @비서 요청에 Meet 전체 채팅으로 답장해도 돼요. 짧은 답이나
                완료 소식만 공유하고 민감한 내용은 모아에 남겨요.
              </span>
            </label>
            {!state.ready && (
              <p className="hint">
                지금은 참가 서비스가 준비 중이에요. 녹화 파일을 먼저 분석할 수
                있어요.
              </p>
            )}
          </>
        )}
        <label className="check">
          <input type="checkbox" name="agree" required />
          <span>
            참석자의 기록 동의를 받았고 음성·선택한 장면을 OpenAI로 보내
            분석하는 데 동의해요.
          </span>
        </label>
        <p className="hint">
          Codex 구독 한도를 사용해요. 분석 후 임시 녹화는 지우고 회의록과 근거
          장면을 보관해요.
        </p>
        <B
          className="primary wide"
          type="submit"
          disabled={busy || (upload ? !file : !state.ready)}
        >
          {busy ? "처리 중…" : upload ? "회의록 만들기" : "이번 회의에만 참가"}
        </B>
      </form>
    );
  }
  const errorBox = error && (
    <p role="alert" className="warning">
      {error}
    </p>
  );
  const recents = (
    <>
      {records.slice(0, 3).map((r: any) => row(r))}
      {records.length === 0 && (
        <B className="record" onClick={() => run("sample", {}, "")}>
          <span className="doc">
            <Play />
          </span>
          <span className="title">
            <b>예시 회의 분석하기</b>
            <small>합성 녹화 3분 20초 · 구독 한도 사용</small>
          </span>
          <ChevronRight />
        </B>
      )}
    </>
  );
  return (
    <div className={"shell " + (drawer ? "show" : "")}>
      {drawer && (
        <button
          className="scrim"
          aria-label="메뉴 닫기"
          onClick={() => open(false)}
        />
      )}
      <aside>
        <div className="brand">
          <Mark />
          모아
        </div>
        <nav>
          <B
            onClick={() => {
              open(false);
              show("today");
            }}
          >
            <Sun />
            오늘과 목표
          </B>
          <B
            className={page === "home" ? "selected" : ""}
            onClick={() => go("home")}
          >
            <MessageCircle />
            개인 대화
          </B>
          <B
            className={page === "library" ? "selected" : ""}
            onClick={() => go("library")}
          >
            <FolderClosed />
            회의록<span className="count">{records.length || ""}</span>
          </B>
          <B
            className={page === "tasks" ? "selected" : ""}
            onClick={() => go("tasks")}
          >
            <CircleCheckBig />할 일
            <span className="count">{active.length || ""}</span>
          </B>
          {state.phoneHost &&
          location.host === "127.0.0.1:18494" &&
          location.pathname.startsWith("/ext/moa/") ? (
            <B onClick={() => show("phone")}>
              <Smartphone />
              휴대폰 연결
            </B>
          ) : null}
          {location.pathname.startsWith("/ext/moa/") && (
            <B
              onClick={() => {
                location.hash = "account";
                location.reload();
              }}
            >
              <KeyRound />
              로그인 설정
            </B>
          )}
        </nav>
        {records.length > 0 && (
          <div className="recent">
            <small>최근 회의</small>
            {records.slice(0, 7).map((r: any) => row(r, true))}
          </div>
        )}
        <div className="footer">
          <span className={"dot " + (linked && !offline ? "on" : "")} />
          <span>
            {offline
              ? "다시 연결 중"
              : state.server
                ? "서버 Codex"
                : state.mac
                  ? "Mac Codex"
                  : "로그인 대기"}
          </span>
          <B
            size="icon"
            aria-label="테마 전환"
            onClick={() => change(theme === "dark" ? "light" : "dark")}
          >
            {theme === "dark" ? <Sun /> : <Moon />}
          </B>
        </div>
      </aside>
      <main>
        <header>
          <B
            size="icon"
            className="mobile"
            aria-label="메뉴"
            onClick={() => open(true)}
          >
            <PanelLeft />
          </B>
          {room !== "home" && (
            <B size="icon" aria-label="목록" onClick={() => go("library")}>
              <ChevronLeft />
            </B>
          )}
          <b>
            {page === "tasks"
              ? "할 일"
              : page === "library"
                ? "회의록"
                : room === "home"
                  ? "개인 대화"
                  : "회의 상세"}
          </b>
          <div className="line end">
            {page === "tasks" ? (
              <B className="outline" onClick={() => show("task")}>
                <Plus />할 일 추가
              </B>
            ) : (
              <B className="outline" onClick={() => show("join")}>
                <Video />
                Meet 참가
              </B>
            )}
            {(room !== "home" ||
              (page === "home" && state.messages.length > 0)) && (
              <B
                size="icon"
                aria-label="기록 삭제"
                onClick={() => show("delete")}
              >
                <Ellipsis />
              </B>
            )}
          </div>
        </header>
        {offline && (
          <div className="notice">
            연결이 끊겼어요. 자동으로 다시 연결할게요.
          </div>
        )}
        {!linked && current && !offline && (
          <div className="notice">
            Codex 연결을 기다리고 있어요. 접수한 작업은 연결되면 시작해요.
          </div>
        )}
        {!modal && errorBox}
        <div className="scroll" key={page}>
          <div className="column">
            {records
              .filter((r: any) => r.hasOffer && r.id !== room)
              .map((r: any) => (
                <section className="request" key={r.id}>
                  <small>{r.title} · 조사 제안</small>
                  <p>회의에서 확인할 주제가 나왔어요.</p>
                  <B className="outline" onClick={() => go(r.id)}>
                    조사 제안 보기
                  </B>
                </section>
              ))}
            {state.pending.map((p: any) => (
              <section key={p.id} className="request">
                <small>
                  Meet 요청 · {p.sender} · {time(p.at)}
                </small>
                <p>{p.text}</p>
                <div className="line wrap">
                  <B
                    className="primary"
                    disabled={busy}
                    onClick={() =>
                      run("decide", { id: p.id, choice: "approve" }, p.room)
                    }
                  >
                    초안 만들기
                  </B>
                  {!!p.linkable &&
                    state.rooms.some(
                      (r: any) => r.id === p.room && r.status === "joined",
                    ) && (
                      <B
                        className="outline"
                        onClick={() => show("pair" + p.id)}
                      >
                        내 요청으로 연결
                      </B>
                    )}
                  <B
                    onClick={() =>
                      run("decide", { id: p.id, choice: "ignore" }, p.room)
                    }
                  >
                    건너뛰기
                  </B>
                </div>
              </section>
            ))}
            {page === "tasks" ? (
              <section className="listing">
                <h1>할 일 {active.length}개</h1>
                <p className="hint">
                  매일 9시, 13시, 17시, 21시(한국 시간)에 기한을 확인해요. 같은
                  내용은 하루에 한 번만 알려요.
                </p>
                {state.tasks.map((t: any) => (
                  <div className="task" key={t.id}>
                    <label>
                      <input
                        type="checkbox"
                        checked={!!t.done}
                        disabled={busy}
                        onChange={(e) =>
                          run("done", { id: t.id, done: e.target.checked })
                        }
                      />
                      <span>{t.title}</span>
                    </label>
                    <small>{t.due}</small>
                    <B
                      size="icon"
                      aria-label="할 일 삭제"
                      onClick={() => show("taskDelete" + t.id)}
                    >
                      <Trash2 />
                    </B>
                  </div>
                ))}
              </section>
            ) : page === "library" ? (
              <section className="listing">
                <div className="row">
                  <h1>회의록</h1>
                  <B className="outline" onClick={() => show("upload")}>
                    <Paperclip />
                    녹화 파일
                  </B>
                </div>
                {records.length ? records.map((r: any) => row(r)) : recents}
              </section>
            ) : (
              state.selected === room && (
                <>
                  {room === "home" && !state.messages.length ? (
                    <section className="welcome">
                      <Mark big />
                      <h1>무엇을 도와드릴까요?</h1>
                      {composer}
                      <div className="row history">
                        <h3>최근 회의</h3>
                        {records.length > 0 && (
                          <B className="small" onClick={() => go("library")}>
                            전체 보기
                            <ChevronRight />
                          </B>
                        )}
                      </div>
                      {recents}
                    </section>
                  ) : (
                    <>
                      {room !== "home" && current && (
                        <section className="detail">
                          <small>
                            {date(current.created)} · {time(current.created)} ·{" "}
                            {current.kind === "meet"
                              ? meetingPlatformNames.google_meet
                              : current.kind === "sample"
                                ? "합성 녹화"
                                : "파일 분석"}
                          </small>
                          <h1>{current.title}</h1>
                          {current.status !== "ready" && (
                            <div className="line wrap">
                              <span>
                                {current.status === "joined"
                                  ? current.capturing
                                    ? "녹화 중 · 채팅 요청 가능"
                                    : "입장 완료 · 녹화 대기 중"
                                  : status[current.status]}
                              </span>
                              {["joining", "waiting", "joined"].includes(
                                current.status,
                              ) && (
                                <B
                                  className="outline"
                                  onClick={() => run("leave")}
                                >
                                  회의 나가기
                                </B>
                              )}
                              {current.status === "failed" &&
                                current.retryable && (
                                  <B
                                    className="outline"
                                    onClick={() => run("retry")}
                                  >
                                    다시 시도
                                  </B>
                                )}
                            </div>
                          )}
                          {current.capturing && (
                            <p className="hint">
                              회의 채팅에서 <b>@비서 발표 자료 준비해</b>처럼
                              요청하세요.{" "}
                              {current.publicReplies
                                ? "긴 초안은 모아에 남기고 필요한 답만 공유해요."
                                : "일반 요청의 결과는 모아에만 남겨요."}
                            </p>
                          )}
                          {current.kind === "meet" &&
                            ["joining", "joined", "waiting"].includes(
                              current.status,
                            ) && (
                              <label className="check">
                                <input
                                  type="checkbox"
                                  checked={!!current.publicReplies}
                                  disabled={busy}
                                  onChange={(e) =>
                                    run("replies", {
                                      enabled: e.target.checked,
                                    })
                                  }
                                />
                                일반 @비서 요청에 Meet 전체 채팅으로 답장 허용
                              </label>
                            )}
                          {current.captions && current.capturing && (
                            <label className="check">
                              <input
                                type="checkbox"
                                checked={!!current.publicOffers}
                                disabled={busy}
                                onChange={(e) =>
                                  run("publicOffers", {
                                    enabled: e.target.checked,
                                  })
                                }
                              />
                              <span>
                                Meet 전체 채팅에 먼저 제안
                                <small>
                                  {current.paired || current.hostMode
                                    ? "3분 안에 “응, 찾아봐” 또는 “이번엔 됐어”처럼 채팅으로 답하세요."
                                    : "채팅에서 승인하려면 먼저 본인의 @비서 요청을 보내고 내 요청으로 연결하세요."}
                                </small>
                              </span>
                            </label>
                          )}
                          {current.captions && current.capturing && (
                            <div className="line wrap">
                              <span className="hint">
                                {!state.server
                                  ? "서버 분석기 연결 대기"
                                  : current.captions === "active"
                                    ? "한국어 자막으로 조사할 내용 확인 중"
                                    : current.captions === "error"
                                      ? "자막 연결을 다시 시도하고 있어요"
                                      : "한국어 자막 대기 중"}
                              </span>
                              <B
                                className="outline"
                                disabled={busy}
                                onClick={() => run("stopCaptions")}
                              >
                                제안 중지
                              </B>
                            </div>
                          )}
                          {!!current.hostMode && current.capturing && (
                            <p className="hint">
                              주최자로 확인된 한 사람의 요청만 자동으로
                              처리해요.
                            </p>
                          )}
                          {(!!current.paired || !!current.hostMode) &&
                            current.status === "joined" && (
                              <B
                                className="outline"
                                onClick={() => run("unpair")}
                              >
                                자동 초안 연결 해제
                              </B>
                            )}
                          {current.error && (
                            <p className="warning">{current.error}</p>
                          )}
                        </section>
                      )}
                      {state.messages.map((m: any, i: number) => {
                        if (m.role === "offer")
                          return (
                            <section key={m.id} className="request">
                              <small>조사 제안</small>
                              <p>
                                <b>{m.text}</b>에 대해 찾아볼까요?
                              </p>
                              <small>
                                위 주제만 공개 웹에서 검색해요. 근거를 얻지
                                못하면 Google 뉴스에서 관련 기사를 찾아요.
                                여기서 승인하면 조사 결과는 나만 볼 수 있어요.
                              </small>
                              <div className="line wrap">
                                <B
                                  className="primary"
                                  disabled={busy}
                                  onClick={() =>
                                    run("offer", { id: m.id, accept: true })
                                  }
                                >
                                  비공개로 조사
                                </B>
                                <B
                                  disabled={busy}
                                  onClick={() =>
                                    run("offer", { id: m.id, accept: false })
                                  }
                                >
                                  건너뛰기
                                </B>
                              </div>
                            </section>
                          );
                        if (m.role === "skipped") return null;
                        const prev = state.messages[i - 1];
                        const user = m.role === "user",
                          note = m.role === "notes";
                        return (
                          <React.Fragment key={m.id}>
                            {!note &&
                              needsTimeSeparator(
                                new Date(m.at),
                                prev && new Date(prev.at),
                              ) && (
                                <div className="stamp">
                                  {formatTimeSeparator(
                                    new Date(m.at),
                                    "ko-KR",
                                    { today: "오늘", yesterday: "어제" },
                                  )}
                                </div>
                              )}
                            <article
                              className={
                                user ? "bubble" : note ? "note" : "reply"
                              }
                            >
                              {!user && (
                                <div className="line author">
                                  <Mark />
                                  {note
                                    ? "회의 요약"
                                    : m.role === "approved"
                                      ? "조사 요청"
                                      : m.role === "research"
                                        ? "조사 결과"
                                        : m.role === "draft"
                                          ? "요청한 초안"
                                          : m.role === "meet_reply"
                                            ? "Meet 전체 채팅 · 전송 요청됨"
                                            : m.role === "meet_uncertain"
                                              ? "Meet 전체 채팅 · 전송 확인 필요"
                                              : "모아"}
                                  <B
                                    size="icon"
                                    aria-label="본문 복사"
                                    onClick={() => {
                                      navigator.clipboard
                                        .writeText(m.text)
                                        .then(() => {
                                          copy(m.id);
                                          setTimeout(() => copy(0), 2000);
                                        });
                                    }}
                                  >
                                    {copied === m.id ? <Check /> : <Copy />}
                                  </B>
                                </div>
                              )}
                              {user ? (
                                m.text
                              ) : (
                                <Contents
                                  text={m.text}
                                  links={m.role === "research"}
                                />
                              )}
                              {note && state.evidence.length > 0 && (
                                <>
                                  <h3>근거 장면</h3>
                                  <div className="frames">
                                    {state.evidence.map((f: any) => (
                                      <B
                                        key={f.name}
                                        onClick={() => {
                                          zoom(f.name);
                                          show("frame");
                                        }}
                                      >
                                        <img
                                          src={"./frame/" + room + "/" + f.name}
                                          alt="공유 화면"
                                          loading="lazy"
                                        />
                                        <span>
                                          {transcriptTime(f.time * 1000)}
                                        </span>
                                      </B>
                                    ))}
                                  </div>
                                </>
                              )}
                              {state.suggestions
                                ?.filter((s: any) => s.msg === m.id)
                                .map((s: any) => (
                                  <div className="task" key={s.id}>
                                    <span className="suggest">
                                      {s.title}{" "}
                                      {s.due && <small>{s.due}</small>}
                                    </span>
                                    <B
                                      className="outline"
                                      onClick={() => {
                                        propose(s);
                                        setTask(s.title);
                                        show("task");
                                      }}
                                    >
                                      확인 후 추가
                                    </B>
                                    <B
                                      size="icon"
                                      aria-label="제안 닫기"
                                      onClick={() =>
                                        run("dismiss", { id: s.id })
                                      }
                                    >
                                      <X />
                                    </B>
                                  </div>
                                ))}
                              {(note ||
                                m.role === "draft" ||
                                m.role === "research") && (
                                <div className="line wrap">
                                  {location.pathname.startsWith(
                                    "/ext/moa/",
                                  ) && (
                                    <B
                                      className="outline"
                                      onClick={() => {
                                        setTransfer(m.text);
                                        show("transfer");
                                      }}
                                    >
                                      <MessageCircle />
                                      봇에게 전달
                                    </B>
                                  )}
                                  {note && (
                                    <B
                                      disabled={busy || processing}
                                      className="outline"
                                      onClick={() =>
                                        run("chat", {
                                          text: "이 회의에서 정해진 할 일을 담당자와 기한을 포함해 추출해 줘.",
                                        })
                                      }
                                    >
                                      <ClipboardList />할 일 추출
                                    </B>
                                  )}
                                  <B
                                    className="outline"
                                    onClick={() => {
                                      setTask(
                                        window
                                          .getSelection()
                                          ?.toString()
                                          .slice(0, 180) || "",
                                      );
                                      show("task");
                                    }}
                                  >
                                    <Plus />
                                    직접 추가
                                  </B>
                                </div>
                              )}
                            </article>
                          </React.Fragment>
                        );
                      })}
                      {jobs
                        .filter(
                          (j: any) =>
                            j.kind !== "listen" && j.kind !== "intent",
                        )
                        .map((j: any, i: number) => (
                          <p key={i} className="line hint">
                            <LoaderCircle className="spinner" />
                            {j.progress ||
                              (!linked
                                ? "연결 대기 중"
                                : j.kind === "research"
                                  ? "공개 자료 조사 중"
                                  : j.kind === "draft"
                                    ? "초안 준비 중"
                                    : "처리 중")}
                          </p>
                        ))}
                      <div ref={ending} />
                    </>
                  )}
                </>
              )
            )}
          </div>
        </div>
        {!["tasks", "library"].includes(page) &&
          state.selected === room &&
          ((page === "home" && state.messages.length > 0) ||
            (room !== "home" && current?.status === "ready")) && (
            <div className="bottom">
              <div className="column">{composer}</div>
            </div>
          )}
      </main>
      {!!modal && (
        <Sheet
          title={
            modal === "today"
              ? "오늘과 목표"
              : modal === "phone"
                ? "휴대폰 연결"
                : modal === "transfer"
                  ? "모아 봇에게 전달"
                  : modal === "join"
                    ? "회의에 비서 보내기"
                    : modal === "upload"
                      ? "녹화 파일 분석"
                      : modal === "task"
                        ? "할 일 추가"
                        : modal === "frame"
                          ? "근거 장면"
                          : modal.startsWith("pair")
                            ? "내 채팅 연결"
                            : "삭제 확인"
          }
          close={close}
        >
          {modal === "today" ? (
            <Today />
          ) : modal === "phone" ? (
            <Phone host={state.phoneHost} />
          ) : modal === "transfer" ? (
            <Transfer value={transfer} />
          ) : modal === "join" || modal === "upload" ? (
            meetingForm(modal === "upload")
          ) : modal === "task" ? (
            newTask
          ) : modal === "frame" ? (
            <img
              className="large"
              src={"./frame/" + room + "/" + frame}
              alt="공유 화면"
            />
          ) : modal.startsWith("pair") ? (
            <>
              <p>
                방금 직접 보낸 요청인가요? 승인하면 이 회의가 끝날 때까지 같은
                발신자의 다음 @비서 요청을 최대 8건까지 자동으로 작성해요. 전체
                채팅 답장을 허용했다면 이번 요청부터 짧은 답을 공유할 수 있어요.
              </p>
              <B
                className="primary wide"
                onClick={() => {
                  const id = modal.slice(4);
                  run(
                    "decide",
                    { id, choice: "pair" },
                    state.pending.find((p: any) => p.id === id)?.room,
                  );
                }}
              >
                내가 보낸 요청이에요
              </B>
            </>
          ) : (
            <>
              <p>
                {modal.startsWith("taskDelete")
                  ? "선택한 할 일을 삭제할까요?"
                  : room === "home"
                    ? "개인 대화 내역을 모두 지울까요? 회의록과 할 일은 남아요."
                    : "이 회의의 기록과 근거 장면, 후속 대화를 지울까요?"}
              </p>
              <B
                className="danger wide"
                disabled={busy}
                onClick={() =>
                  modal.startsWith("taskDelete")
                    ? run("forgetTask", { id: modal.slice(10) })
                    : run("delete", {}, "home")
                }
              >
                삭제
              </B>
            </>
          )}
          {errorBox}
        </Sheet>
      )}
    </div>
  );
}
createRoot(document.getElementById("app")!).render(
  location.hash === "#account" && location.pathname.startsWith("/ext/moa/") ? (
    <LoginSettings />
  ) : (
    <App />
  ),
);
