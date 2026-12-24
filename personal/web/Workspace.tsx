import React, { useState } from "react";
import { MailBrowser } from "./MailBrowser";
import { Button } from "../../packages/ui-web/src/components/ui/button";
import type { Mailbox } from "../src/sources";
import type { dashboard } from "../src/planner";
export type Day = ReturnType<typeof dashboard> & {
  mailbox: ReturnType<Mailbox["status"]>;
};
type Save = (action?: object, done?: () => void) => Promise<void>;
export function Workspace({
  day,
  save,
  children,
}: {
  day: Day;
  save: Save;
  children: React.ReactNode;
}) {
  const [section, view] = useState("피드");
  const [memory, write] = useState(""),
    [draft, ask] = useState("");
  const [topic, edit] = useState<string | null>(null);
  const box = day.mailbox;
  const tasks =
    day.attention.length +
    day.work.filter((w) => w.state !== "done" && w.state !== "cancelled")
      .length;
  const records = day.items.filter((r) =>
    section === "아이디어" ? r.kind === "idea" : r.kind !== "idea",
  );
  function prepare(text: string) {
    void save({ action: "prepare", text: text.slice(0, 350) }, () => {
      ask("");
      view("작업");
    });
  }
  return (
    <>
      <nav aria-label="비서 메뉴" className="assistant-sections">
        {["피드", "자료", "아이디어", "작업", "기억", "메일"].map((name) => (
          <button
            type="button"
            key={name}
            aria-pressed={name === section}
            onClick={() => view(name)}
          >
            {name}
            {name === "작업" && tasks > 0 ? " " + tasks : ""}
          </button>
        ))}
      </nav>
      {section === "피드" ? (
        children
      ) : section === "작업" ? (
        <>
          {!day.work.length && !day.attention.length && (
            <small>아직 처리 중인 일이 없어요.</small>
          )}
          {day.attention.map((r) => (
            <article key={r.id}>
              <b>
                {r.bot} ·{" "}
                {r.status === "failed"
                  ? "실패"
                  : r.status === "waiting_takeover"
                    ? "직접 조작 필요"
                    : "답변 또는 승인 대기"}
              </b>
              <p>{r.title}</p>
              <small>해당 봇과의 대화에서 이어가세요.</small>
            </article>
          ))}
          {day.work.map((w) => (
            <article key={w.id}>
              <b>{w.title}</b>
              <div className="row">
                <small>
                  {w.detail}
                  {w.attempts > 1 ? " · " + w.attempts + "회 시도" : ""}
                </small>
                {w.kind === "media" ? (
                  <small>회의록에서 확인</small>
                ) : w.state === "paused" && w.kind !== "brief" ? (
                  <Button
                    onClick={() => save({ action: "resumeWork", id: w.id })}
                  >
                    이어서 진행
                  </Button>
                ) : ["retry", "pending", "running"].includes(w.state) ? (
                  <Button
                    onClick={() => save({ action: "stopWork", id: w.id })}
                  >
                    중지
                  </Button>
                ) : null}
              </div>
            </article>
          ))}
        </>
      ) : section === "기억" ? (
        <>
          <label>
            <input
              type="checkbox"
              checked={day.linkChief}
              onChange={(e) =>
                save({ action: "linkChief", enabled: e.target.checked })
              }
            />{" "}
            내 비서와 개인 기록 연결
          </label>
          <small>
            나 혼자 쓰는 공간의 내 비서 개인 대화에서 회의와 목표, 봇 대화와 최근
            자료를 참고해요. 기기와 메일에서 가져온 자료는 3일간 참고해요.
          </small>
          <div className="row">
            <input
              aria-label="기억할 내용"
              placeholder="기억할 약속이나 선호"
              maxLength={500}
              value={memory}
              onChange={(e) => write(e.target.value)}
            />
            <Button
              disabled={!memory.trim()}
              onClick={() =>
                save({ action: "memory", text: memory }, () => write(""))
              }
            >
              기억하기
            </Button>
          </div>
          {day.inputs.map((r) => (
            <article key={r.id}>
              <div className="row">
                <small>
                  {r.label} · {new Date(r.at).toLocaleString("ko-KR")}
                </small>
                <Button onClick={() => save({ action: "forget", id: r.id })}>
                  지우기
                </Button>
              </div>
              {r.body}
              {r.kind === "mail" && (
                <div>
                  <Button
                    onClick={() =>
                      prepare("다음 메일에 답장할 초안을 만들어 줘. " + r.body)
                    }
                  >
                    답장 초안 만들기
                  </Button>
                </div>
              )}
            </article>
          ))}
        </>
      ) : section === "메일" ? (
        <>
          <h3>네이버</h3>
          <MailBrowser />
          <details className="mail-settings">
            <summary>
              메일 자동 확인 · {box.connected ? "연결됨" : "연결하기"}
            </summary>
            {box.connected ? (
              <>
                <small>
                  {box.error ||
                    "최근 확인 · " + new Date(box.last).toLocaleString("ko-KR")}
                </small>
                <form
                  className="row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void save(
                      {
                        action: "checkMail",
                        query: new FormData(e.currentTarget).get("query"),
                      },
                      () => view("기억"),
                    );
                  }}
                >
                  <input
                    aria-label="메일 제목"
                    name="query"
                    maxLength={80}
                    placeholder="제목 검색 또는 최근 메일"
                  />
                  <Button type="submit" disabled={box.busy}>
                    확인하기
                  </Button>
                </form>
                <Button
                  onClick={() => {
                    if (
                      confirm(
                        "비밀번호와 저장한 미리보기, 하겠다고 하신 문장, 찾은 정기 결제를 지울까요? 지난 아침 브리핑에서도 정기 결제가 빠지고, 정기 결제만 있던 카드는 사라져요. 기존 대화와 나머지 브리핑, 할 일, 초안은 유지돼요.",
                      )
                    )
                      void save({ action: "disconnectMail" });
                  }}
                >
                  연결 해제
                </Button>
              </>
            ) : (
              <>
                <small>
                  IMAP을 켠 뒤{" "}
                  <a
                    href="https://nid.naver.com/user2/help/myInfoV2?lang=ko_KR"
                    target="_blank"
                    rel="noreferrer"
                  >
                    네이버 보안설정
                  </a>
                  에서 2단계 인증으로 발급한 앱 비밀번호를 사용하세요. 서버에
                  암호화해 저장하고 최근 받은 메일 8통의 제목과 미리보기를 개인
                  비서가 참고해요. 아침에는 최근 10일 동안 주고받은 메일을 살펴
                  아직 답이 없는 메일과 하겠다고 하신 일을 찾고, 그 메일의 받는
                  사람과 제목, 글 일부를 봐요. 하겠다고 하신 문장은 받는 사람,
                  제목과 함께 저장하고 기한이 지나고 한 달쯤 뒤에 지워요.
                  첨부파일은 이름과 크기만 저장하고, 내용은 물어보신 파일 하나만
                  그때 열어요.
                </small>
                <small>
                  하루에 한 번은 결제 메일에서 보낸 곳, 금액, 날짜를 찾아
                  저장하고 정기 결제를 알려 드려요. 이 일에는 AI 모델을 쓰지
                  않고, 찾은 내용도 보내지 않아요.
                </small>
                <form
                  className="assistant-mail"
                  autoComplete="off"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const f = new FormData(e.currentTarget);
                    e.currentTarget.reset();
                    void save(
                      {
                        action: "attachMail",
                        mail: f.get("email"),
                        password: f.get("secret"),
                      },
                      () => view("기억"),
                    );
                  }}
                >
                  <input
                    name="email"
                    aria-label="네이버 메일 주소"
                    type="email"
                    placeholder="네이버 메일 주소"
                    required
                  />
                  <input
                    name="secret"
                    aria-label="네이버 앱 비밀번호"
                    type="password"
                    autoComplete="off"
                    placeholder="네이버 앱 비밀번호"
                    required
                  />
                  <Button type="submit">메일 읽기 연결</Button>
                </form>
              </>
            )}
          </details>
        </>
      ) : (
        <>
          {section === "자료" && (
            <>
              <textarea
                aria-label="준비할 자료"
                value={draft}
                maxLength={350}
                onChange={(e) => ask(e.target.value)}
                placeholder="예) 금요일 회의에서 쓸 발표 자료를 준비해 줘"
              />
              <Button disabled={!draft.trim()} onClick={() => prepare(draft)}>
                자료 준비
              </Button>
            </>
          )}
          {!records.length && (
            <small>
              {section === "자료"
                ? "준비한 자료와 관심 소식이 여기에 모여요."
                : "목표와 관심사에 맞는 제안을 여기에 모아둘게요."}
            </small>
          )}
          {records.map((r) => (
            <article key={r.id}>
              <details>
                <summary>{r.title}</summary>
                <p>{r.body}</p>
                {r.kind === "news" &&
                  (r.body as string)
                    .match(/https:\/\/[^\s<>\])]+/g)
                    ?.map((url, i) => (
                      <a
                        key={i}
                        href={url}
                        target="_blank"
                        rel="noreferrer noopener"
                      >
                        출처 {i + 1} 열기{" "}
                      </a>
                    ))}
                <div className="row">
                  {r.kind === "idea" && (
                    <Button onClick={() => prepare(r.title + " " + r.body)}>
                      자료로 준비
                    </Button>
                  )}
                  <Button
                    onClick={() => {
                      if (confirm("이 자료를 지울까요?"))
                        void save({ action: "deleteItem", id: r.id });
                    }}
                  >
                    삭제
                  </Button>
                </div>
              </details>
            </article>
          ))}
          {section === "자료" && (
            <>
              <h3>관심 소식</h3>
              <small>
                이 주제만 공개 웹에서 검색해요. 비우고 저장하면 검색을 멈춰요.
              </small>
              <div className="row">
                <input
                  aria-label="공개 검색 주제"
                  maxLength={90}
                  placeholder="안드로이드 개발 소식"
                  value={topic ?? day.newsTopic}
                  onChange={(e) => edit(e.target.value)}
                />
                <Button
                  disabled={topic === null || topic === day.newsTopic}
                  onClick={() =>
                    save({ action: "newsTopic", text: topic }, () => edit(null))
                  }
                >
                  {topic !== null && !topic.trim()
                    ? "검색 중지"
                    : "검색하고 저장"}
                </Button>
              </div>
            </>
          )}
        </>
      )}
    </>
  );
}
