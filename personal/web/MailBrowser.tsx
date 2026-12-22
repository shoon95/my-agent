import React, { useEffect, useRef, useState } from "react";
import { Button } from "../../packages/ui-web/src/components/ui/button";

const sites = {
  mail: "네이버 메일",
  calendar: "네이버 캘린더",
  map: "네이버 지도",
};
type ViewId = keyof typeof sites | "setup" | "agenda" | "booking";
type Session = {
  title: string;
  botId: string;
  spaceId: string;
  leaseId: string;
  screen: string;
};
async function control(s: Session, method: "heartbeat" | "release") {
  const payload =
    method === "heartbeat"
      ? { controlLeaseId: s.leaseId }
      : { leaseId: s.leaseId };
  const res = await fetch("/rpc/computer/" + method, {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    keepalive: method === "release",
    headers: {
      "Content-Type": "application/json",
      "x-rakazo-space-id": s.spaceId,
    },
    body: JSON.stringify({ json: { botId: s.botId, ...payload } }),
  });
  return res.ok;
}
export function MailBrowser() {
  const [busy, setBusy] = useState(false);
  const [problem, report] = useState("");
  const [session, show] = useState<Session | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef<AbortController | null>(null);
  const current = useRef<Session | null>(null);
  function release() {
    pending.current?.abort();
    pending.current = null;
    const held = current.current;
    current.current = null;
    if (held) void control(held, "release").catch(() => {});
  }
  function close() {
    release();
    show(null);
    setBusy(false);
  }
  useEffect(() => {
    window.addEventListener("pagehide", close);
    return () => {
      window.removeEventListener("pagehide", close);
      release();
    };
  }, []);
  useEffect(() => {
    if (!session) return;
    dialog.current?.showModal();
    const heartbeat = setInterval(async () => {
      if (current.current !== session) return;
      if (
        !(await control(session, "heartbeat").catch(() => false)) &&
        current.current === session
      ) {
        close();
        report("연결이 끊겼어요. 브라우저를 다시 열어 주세요.");
      }
    }, 15000);
    return () => clearInterval(heartbeat);
  }, [session]);
  const retry = useRef<Partial<Record<ViewId, string>>>({});
  async function start(view: ViewId = "mail") {
    const send = view === "agenda" || view === "setup" || view === "booking";
    if (
      view === "setup" &&
      !window.confirm(
        "네이버 비서에게 외부 메일 앱 접근(IMAP)을 켜도록 맡길까요? 보안설정과 앱 비밀번호 발급은 직접 진행해 주세요.",
      )
    )
      return;
    if (pending.current || current.current) return;
    const task = new AbortController();
    pending.current = task;
    setBusy(true);
    report("");
    const timer = setTimeout(() => task.abort(), 90000);
    try {
      const r = await fetch("/ext/moa/naver", {
        method: "POST",
        credentials: "same-origin",
        redirect: "error",
        signal: task.signal,
        headers: {
          "Content-Type": "application/json",
          "x-personal": "1",
          "x-naver-view": view,
          ...(send
            ? { "x-naver-nonce": (retry.current[view] ??= crypto.randomUUID()) }
            : {}),
        },
        body: "{}",
      });
      const result = (await r.json()) as Session & {
        error?: string;
        taskId?: string;
      };
      if (!r.ok) {
        if (pending.current === task)
          report(result.error || "로그인을 확인하고 다시 시도해 주세요.");
        return;
      }
      if (send && result.botId && result.taskId && result.spaceId) {
        delete retry.current[view];
        if (pending.current === task && !task.signal.aborted)
          window.location.assign("/app/" + encodeURIComponent(result.botId));
        return;
      }
      if (!result.botId || !result.leaseId || !result.spaceId) throw Error();
      if (
        send ||
        pending.current !== task ||
        task.signal.aborted ||
        !/^\/novnc\/session\/control\/[\w.-]+\//.test(result.screen)
      ) {
        await control(result, "release");
        throw Error();
      }
      result.title = sites[view];
      current.current = result;
      show(result);
    } catch {
      if (pending.current === task)
        report(
          "브라우저가 열리지 않았어요. 로그인 상태를 확인하고 다시 시도해 주세요.",
        );
    } finally {
      clearTimeout(timer);
      if (pending.current === task) {
        pending.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <>
      <small>
        처음에는 메일을 열어 로그인한 뒤 화면을 닫아 주세요. 로그인은 서버의
        전용 브라우저에 남을 수 있어요.
      </small>
      <Button
        className="primary"
        disabled={busy || !!session}
        onClick={() => void start()}
      >
        {busy ? "여는 중…" : "네이버 메일 열기"}
      </Button>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(2,minmax(0,1fr))",
          gap: 8,
        }}
      >
        {(
          [
            ["calendar", "캘린더 열기"],
            ["map", "지도 열기"],
            ["setup", "메일 설정 맡기기"],
            ["agenda", "오늘·내일 일정 확인"],
            ["booking", "예약 준비"],
          ] as const
        ).map(([id, label]) => (
          <Button
            key={id}
            style={{
              gridColumn: id === "setup" ? "1 / -1" : undefined,
              border:
                "1px solid color-mix(in srgb, currentColor 16%, transparent)",
            }}
            disabled={busy || !!session}
            onClick={() => void start(id)}
          >
            {label}
          </Button>
        ))}
      </div>
      {problem ? <small role="alert">{problem}</small> : null}
      {session && (
        <dialog
          className="mail-viewer"
          aria-label={session.title}
          ref={dialog}
          onClose={close}
        >
          <div className="row">
            <strong>{session.title}</strong>
            <Button onClick={close}>닫기</Button>
          </div>
          <iframe
            title="네이버 전용 브라우저"
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            src={session.screen}
          />
        </dialog>
      )}
    </>
  );
}
