import React, { useEffect, useState, useRef } from "react";
import { Button as B } from "../../packages/ui-web/src/components/ui/button";

type Bot = {
  id: string;
  name: string;
  threadId: string;
  conversationMode: "shared" | "private";
  archivedAt: string | null;
};
async function rpc<T>(
  path: "bots/list" | "threads/send",
  json: object,
): Promise<T> {
  const r = await fetch("/rpc/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ json }),
    redirect: "error",
  });
  if (!r.ok) throw Error("Moa");
  const data = await r.json();
  if (data.error || !data.json) throw Error("Moa");
  return data.json;
}
const list = async () =>
  (await rpc<Bot[]>("bots/list", {})).filter(
    (b) => !b.archivedAt && b.threadId && b.id && b.name,
  );
export function Transfer({ value }: { value: string }) {
  const [bots, setBots] = useState<Bot[] | null>(null);
  const [target, choose] = useState(""),
    [body, edit] = useState(value);
  const [status, update] = useState<"draft" | "sending" | "sent" | "uncertain">(
    "draft",
  );
  const [error, warn] = useState("");
  const nonce = useRef(crypto.randomUUID());
  const sending = useRef(false);
  useEffect(() => {
    void list().then(setBots, () =>
      warn("모아에서 봇 목록을 열 수 없어요. 로그인 상태를 확인해 주세요."),
    );
  }, []);
  const bot = bots?.find((b) => b.id === target);
  async function send() {
    if (!bot || !body.trim() || sending.current || status !== "draft") return;
    sending.current = true;
    update("sending");
    warn("");
    let submitted = false;
    try {
      const latest = await list();
      const current = latest.find((b) => b.id === target);
      if (
        !current ||
        current.threadId !== bot.threadId ||
        current.name !== bot.name ||
        current.conversationMode !== bot.conversationMode
      ) {
        setBots(latest);
        choose("");
        warn("대화 설정이 바뀌었어요. 보낼 봇을 다시 확인해 주세요.");
        update("draft");
        return;
      }
      submitted = true;
      await rpc("threads/send", {
        botId: bot.id,
        expectedThreadId: bot.threadId,
        meetingTranscript: body.trim(),
        clientNonce: nonce.current,
      });
      update("sent");
    } catch {
      update(submitted ? "uncertain" : "draft");
      if (!submitted) warn("봇 정보를 확인할 수 없어 보내지 않았어요.");
    } finally {
      sending.current = false;
    }
  }
  if ((status === "sent" || status === "uncertain") && bot)
    return (
      <>
        <p role="status">
          {status === "sent"
            ? bot.name + " 대화에 보냈어요."
            : "전송 여부를 확인할 수 없어요. 다시 보내기 전에 해당 대화를 확인해 주세요."}
        </p>
        <a
          className="bot-link"
          href={"/app/" + encodeURIComponent(bot.id)}
          rel="noreferrer"
          target="_blank"
        >
          봇 대화 열기 ↗
        </a>
      </>
    );
  return (
    <>
      {error && (
        <p role="alert" className="warning">
          {error}
        </p>
      )}
      {!bots ? (
        !error && <p>봇을 불러오고 있어요.</p>
      ) : !bots.length ? (
        <p>모아에서 봇을 먼저 만들어 주세요.</p>
      ) : (
        <>
          <label>
            받는 봇
            <select
              value={target}
              disabled={status === "sending"}
              onChange={(e) => choose(e.target.value)}
            >
              <option value="">봇 선택</option>
              {bots.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ·{" "}
                  {b.conversationMode === "private" ? "개인 대화" : "공유 대화"}
                </option>
              ))}
            </select>
          </label>
          <label>
            보낼 내용
            <textarea
              className="handoff"
              rows={7}
              maxLength={90000}
              value={body}
              disabled={status === "sending"}
              onChange={(e) => edit(e.target.value)}
            />
          </label>
          <p className="hint">
            {bot?.conversationMode === "shared"
              ? "이 봇의 공유 대화를 볼 수 있는 사람에게도 표시돼요. "
              : ""}
            위 텍스트만 회의 자료로 보내요. 녹화와 근거 화면은 모아에 남아요.
          </p>
          <B
            className="primary wide"
            disabled={
              !target ||
              !body.trim() ||
              body.length > 90000 ||
              status === "sending"
            }
            onClick={send}
          >
            {status === "sending" ? "보내는 중…" : "봇 대화로 보내기"}
          </B>
        </>
      )}
    </>
  );
}
