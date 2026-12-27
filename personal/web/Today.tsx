import React, { useState, useEffect } from "react";
import { Workspace, type Day } from "./Workspace";
import { Button } from "../../packages/ui-web/src/components/ui/button";

const stamp = (n: number) =>
  new Date(n).toLocaleString("ko-KR", {
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Seoul",
  });
async function request(action?: object): Promise<Day> {
  const response = await fetch("./today", {
    method: action ? "POST" : "GET",
    headers: { "X-Personal": "1", "Content-Type": "application/json" },
    body: action ? JSON.stringify(action) : undefined,
  });
  const value = await response.json();
  if (!response.ok) throw Error(value.error);
  return value;
}

const askStates: Record<string, string> = {
  approved: "시작 시각에 들어가요. Meet에서 입장을 허용해 주세요.",
  joining: "참가를 요청하고 있어요.",
  done: "참가를 요청했어요. Meet에서 입장을 허용해 주세요.",
};
export function Today() {
  const [day, set] = useState<Day>();
  const [busy, block] = useState(false),
    [error, fail] = useState("");
  const [goal, setGoal] = useState(""),
    [topic, setTopic] = useState(""),
    [delay, hours] = useState(1),
    [interest, edit] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    let revision = 0;
    function reload() {
      const sequence = ++revision;
      request()
        .then((d) => {
          if (current && sequence === revision) set(d);
        })
        .catch(() => {
          if (current) fail("목록을 가져오지 못했어요. 다시 열어 주세요.");
        });
    }
    if (busy) return;
    reload();
    window.addEventListener("assistant-refresh", reload);
    return () => {
      window.removeEventListener("assistant-refresh", reload);
      current = false;
    };
  }, [busy]);
  async function save(action?: object, done?: () => void) {
    if (busy) return;
    block(true);
    fail("");
    try {
      set(await request(action));
      done?.();
    } catch (e) {
      fail(e instanceof Error ? e.message : "다시 시도해 주세요.");
    } finally {
      block(false);
    }
  }
  if (!day)
    return <p role="status">{error || "오늘의 일정을 확인하고 있어요."}</p>;
  return (
    <fieldset className="today" disabled={busy}>
      <div className="row">
        <b>
          {day.today} · 남은 일 {day.tasks.filter((t) => !t.done).length}개
        </b>
        <Button onClick={() => save()}>새로고침</Button>
      </div>
      {error && <p role="alert">{error}</p>}
      {day.holidays.map((h) => (
        <small key={h.date + h.name}>
          {h.date.slice(5)} · {h.name}
        </small>
      ))}
      <Workspace day={day} save={save}>
        <h3>먼저 챙긴 일</h3>
        {day.working && <small>비서가 살펴보고 있어요.</small>}
        {!day.feed.length && !day.working && (
          <small>지금은 새 소식이 없어요.</small>
        )}
        {day.feed.map((n) => (
          <article key={n.id}>
            <div className="row">
              <small>{stamp(n.at)}</small>
              {n.ask !== "asked" && n.ask !== "approved" && (
                <Button onClick={() => save({ action: "hide", id: n.id })}>
                  숨기기
                </Button>
              )}
            </div>
            <div>{n.text}</div>
            {n.ask && n.link && <small>{n.link.replace("https://", "")}</small>}
            {n.ask === "asked" && (
              <small>
                참가를 누르면 음성, 화면, 채팅 기록과 OpenAI 분석에 참가자
                동의를 받았다고 확인하는 거예요. 시작할 때까지 답이 없으면
                들어가지 않아요.
              </small>
            )}
            {askStates[n.ask] && <small>{askStates[n.ask]}</small>}
            {(n.ask === "asked" || n.ask === "approved") && (
              <div className="row">
                {n.ask === "asked" && (
                  <Button
                    onClick={() =>
                      save({ action: "attend", id: n.id, to: "join" })
                    }
                  >
                    참가
                  </Button>
                )}
                <Button
                  onClick={() =>
                    save({ action: "attend", id: n.id, to: "skip" })
                  }
                >
                  {n.ask === "asked" ? "건너뛰기" : "참가 취소"}
                </Button>
              </div>
            )}
          </article>
        ))}
      </Workspace>
      <h3>목표</h3>
      {day.goals.map((g) => (
        <article key={g.id}>
          <b>{g.title}</b>
          <div className="row">
            <label>진행률 {g.progress}%</label>
            {[-10, 10].map((n) => (
              <Button
                key={n}
                disabled={n < 0 ? g.progress === 0 : g.progress === 100}
                onClick={() =>
                  save({
                    action: "progress",
                    id: g.id,
                    value: Math.max(0, Math.min(100, g.progress + n)),
                  })
                }
              >
                {n > 0 ? "+10%" : "−10%"}
              </Button>
            ))}
            <Button
              onClick={() => {
                if (confirm("이 목표를 지울까요?"))
                  void save({ action: "removeGoal", id: g.id });
              }}
            >
              삭제
            </Button>
          </div>
        </article>
      ))}
      <div className="row">
        <input
          aria-label="새 목표"
          maxLength={120}
          placeholder="이루고 싶은 일"
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
        />
        <Button
          disabled={!goal.trim()}
          onClick={() =>
            save({ action: "goal", text: goal }, () => setGoal(""))
          }
        >
          추가
        </Button>
      </div>
      <h3>다시 확인할 일</h3>
      {day.followups.map((f) => (
        <article key={f.id}>
          {f.title}
          <div className="row">
            <small>
              {stamp(f.at)}
              {f.automatic ? " · 비서가 예약" : ""}
            </small>
            <Button onClick={() => save({ action: "cancelLater", id: f.id })}>
              취소
            </Button>
          </div>
        </article>
      ))}
      <input
        aria-label="다시 확인할 일"
        maxLength={150}
        placeholder="확인할 주제"
        value={topic}
        onChange={(e) => setTopic(e.target.value)}
      />
      <div className="row">
        <select
          aria-label="다시 확인할 시간"
          value={delay}
          onChange={(e) => hours(Number(e.target.value))}
        >
          {[1, 3, 24, 168].map((n) => (
            <option key={n} value={n}>
              {n < 24 ? n + "시간" : n / 24 + "일"} 뒤
            </option>
          ))}
        </select>
        <Button
          disabled={!topic.trim() || day.followups.length >= 10}
          onClick={() =>
            save(
              {
                action: "later",
                text: topic,
                at: Date.now() + delay * 3600000,
              },
              () => setTopic(""),
            )
          }
        >
          예약
        </Button>
      </div>
      <h3>자동 제안</h3>
      <small>
        한국 시간 9시, 13시, 17시, 21시와 변경 시 관심사·목표·할 일·최근
        회의록·개인 대화를 서버에서 Codex로 살펴봐요. 필요한 주제는 한 번 더
        확인해요. 이동 시간을 어림하려고 이어진 두 일정의 장소 이름을 AI 모델
        회사로 보내요. 끄면 자동 예약도 취소돼요.
      </small>
      <label>
        <input
          type="checkbox"
          checked={day.enabled}
          onChange={(e) =>
            save({
              action: "preferences",
              enabled: e.target.checked,
              text: day.interests,
            })
          }
        />{" "}
        자동 제안 받기
      </label>
      <textarea
        rows={3}
        value={interest ?? day.interests}
        onChange={(e) => edit(e.target.value)}
        aria-label="관심사"
        maxLength={500}
        placeholder="관심사와 제안 방식을 남겨 주세요."
      />
      <Button
        disabled={interest === null || interest === day.interests}
        onClick={() =>
          save(
            { action: "preferences", enabled: day.enabled, text: interest },
            () => edit(null),
          )
        }
      >
        관심사 저장
      </Button>
    </fieldset>
  );
}
