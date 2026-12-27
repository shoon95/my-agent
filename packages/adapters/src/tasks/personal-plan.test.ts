import { mkdtemp, rm } from "node:fs/promises";
import type { RequestListener } from "node:http";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { personalPlanTools } from "./personal-plan.js";

const added = { task: { id: "t1", title: "우유 사기", due: "", done: 0 }, already: false };
const add = { action: "add_task", text: "우유 사기" };

describe("update_personal_plan", () => {
  /** Calls the tool in a run whose owner wrote `owner`, with a private assistant that `answer`s. */
  async function update(
    owner: string,
    args: object,
    answer?: RequestListener,
    { id = "call-1", joined = "", reply = "" } = {},
  ) {
    const dir = await mkdtemp(path.join(tmpdir(), "plan-"));
    const asked: unknown[] = [];
    const service = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      asked.push([req.url, JSON.parse(body)]);
      if (answer) answer(req, res);
      else res.end(JSON.stringify(added));
    });
    const socket = path.join(dir, "context.sock");
    await new Promise<void>((resolve) => service.listen(socket, resolve));
    try {
      const ctx = {
        deps: { personalAssistantSocket: socket },
        run: { userId: "user-1" },
        runId: "run-1",
        context: { signal: new AbortController().signal },
        trust: {
          loadOwnerWords: async () => owner,
          loadJoinedOwnerWords: async () => joined,
          loadAnsweredReply: async () => reply,
        },
      };
      const finish = async (result: unknown) => result;
      const result = await personalPlanTools.update_personal_plan!(
        ctx as never,
        { name: "update_personal_plan", args, executionId: id, finish } as never,
      );
      return { result, asked };
    } finally {
      service.closeAllConnections();
      service.close();
      await rm(dir, { recursive: true });
    }
  }

  it("changes what the owner's own message asks for, or agrees to in one word", async () => {
    const asked = [["/plan", { account: "user-1", run: "run-1", ...add }]];
    for (const [owner, said] of [
      ["우유 사기\n할 일에  넣어 줘", "할 일에 넣어 줘".normalize("NFD")],
      ["응 ", "응"],
    ] as const)
      expect(await update(owner, { ...add, said })).toEqual({ result: added, asked });
    // Sent while the bot was still answering the first message.
    const late = await update("우유 사기", { ...add, said: "응" }, undefined, { joined: "응" });
    expect(late).toEqual({ result: added, asked });
  });

  it("does not act on a mail, a fragment, a helper, or without the owner's words", async () => {
    const said = "할 일에 넣어 줘";
    const refused = { result: { error: expect.stringMatching(/^Not changed/) }, asked: [] };
    expect(await update("오늘 온 메일 요약해 줘", { ...add, said })).toEqual(refused);
    expect(await update("메일에 응답해 줘", { ...add, said: "응" })).toEqual(refused);
    expect(await update("", { ...add, said: " " })).toEqual(refused);
    expect(await update(said, add)).toEqual(refused);
    const helper = JSON.stringify(["pi-tool", "subagent:1", "call-1"]);
    expect(await update(said, { ...add, said }, undefined, { id: helper })).toEqual(refused);
    expect((await update(said, { action: "remove_goal", said })).asked).toEqual([]);
  });

  it("changes a setting only for words about it, and searches the web only for the owner's words", async () => {
    const summary = "오늘 온 메일 요약해 줘";
    const news = "로봇 청소기 소식 알려 줘";
    const asked = async (owner: string, args: object) =>
      (await update(owner, { said: owner, ...args })).asked.length;
    const off = { action: "set_speaks_first", on: false };
    const topic = (text: string) => ({ action: "set_news_topic", text });
    expect(await asked(summary, off)).toBe(0);
    expect(await asked(summary, { action: "set_interests", text: "" })).toBe(0);
    expect(await asked(summary, topic("메일"))).toBe(0);
    expect(await asked("메일에 나온 회사 소식 알려 줘", topic("한빛상사 인수"))).toBe(0);
    expect(await asked("이제 먼저 말 걸지 마", off)).toBe(1);
    expect(await asked(news, topic("로봇 청소기"))).toBe(1);
    expect(await asked("메일 먼저 요약해 줘", off)).toBe(0);
    expect(await asked("비서 알림이 뭐야?", off)).toBe(0);
    for (const other of [
      "알림을 끄지 마",
      "비서 알림 꺼두지 마",
      "비서 알림 안꺼도 돼",
      "알림이 안 와요",
      "비서 알림이 꺼졌어?",
      "Don't turn off notifications",
      "Notifications don't work",
      "알림 빼먹지 말고 계속 보내 줘",
    ])
      expect(await asked(other, off), other).toBe(0);
    expect(await asked("소식 주제를 대신증권으로 바꿔 줘", topic("대신증권"))).toBe(1);
    for (const not of ["로 검색하지 말고", " 대신"]) {
      const swapped = `한빛상사${not} 로봇으로 소식 주제를 바꿔 줘`;
      expect(await asked(swapped, topic("한빛상사"))).toBe(0);
      expect(await asked(swapped, topic("로봇"))).toBe(1);
    }
    for (const stop of [
      "비서 알림 꺼 줘",
      "비서 알림 계속 보내지 마",
      "먼저 연락 안 해도 돼",
      "Turn off notifications",
    ])
      expect(await asked(stop, off), stop).toBe(1);
    expect(await asked("비서 알림을 끄지 마", { ...off, said: "비서 알림을 끄" })).toBe(0);
    const inner = { ...off, said: "turn off notifications" };
    expect(await asked("Please don't turn off notifications", inner)).toBe(0);
    const noBriefing = { action: "set_morning_briefing", hour: "off" };
    expect(await asked("아침 브리핑 7시로 해 줘", noBriefing)).toBe(0);
    expect(await asked("아침 브리핑은 이제 필요 없어", noBriefing)).toBe(1);
  });

  it("takes a bare yes for a setting only as the answer to a question that names it", async () => {
    const answered = async (owner: string, reply: string, args: object) =>
      (await update(owner, { said: owner, ...args }, undefined, { reply })).asked.length;
    const off = { action: "set_speaks_first", on: false };
    const topic = { action: "set_news_topic", text: "한빛상사" };
    const question = "메일에 있었어요. 소식 주제를 한빛상사로 바꿀까요?";
    expect(await answered("응", question, topic)).toBe(1);
    expect(await answered("네, 그렇게 해 주세요", question, topic)).toBe(1);
    for (const owner of ["아니", "고마워"]) expect(await answered(owner, question, topic)).toBe(0);
    expect(await answered("응", "", topic)).toBe(0);
    expect(await answered("응", "한빛상사 메일이에요. 소식을 모아 드릴까요?", topic)).toBe(0);
    expect(await answered("응", question, off)).toBe(0);
    expect(await answered("응", "먼저 말 걸기를 끌까요?", off)).toBe(1);
    expect(await answered("응", "먼저 말 걸기를 끌까요?", { ...off, on: true })).toBe(0);
    // Each question stands alone, and the yes gives only the value it offered.
    const two = "한빛상사 계약서를 요약할까요? 소식 주제는 로봇으로 바꿀까요?";
    expect(await answered("응", two, topic)).toBe(0);
    expect(await answered("응", two, { ...topic, text: "로봇" })).toBe(1);
    const swap = "한빛상사 말고 로봇으로 소식 주제를 바꿀까요?";
    expect(await answered("응", swap, topic)).toBe(0);
    expect(await answered("응", swap, { ...topic, text: "로봇" })).toBe(1);
    const without = "한빛상사로 검색하지 말고 로봇으로 소식 주제를 바꿀까요?";
    expect(await answered("응", without, topic)).toBe(0);
    expect(await answered("응", without, { ...topic, text: "로봇" })).toBe(1);
    for (const from of ["7시에서", "7시로 하지 말고"]) {
      const briefing = (hour: string) =>
        answered("응", `아침 브리핑을 ${from} 8시로 바꿀까요?`, {
          action: "set_morning_briefing",
          hour,
        });
      expect([await briefing("8"), await briefing("7"), await briefing("off")]).toEqual([1, 0, 0]);
    }
    const on = { ...off, on: true };
    expect(await answered("응", "비서 알림을 다시 켤까요?", on)).toBe(1);
    for (const mail of ["요약해", "다시 보여"])
      expect(await answered("응", `알림 메일을 ${mail} 드릴까요?`, on)).toBe(0);
    const only = "먼저 말 걸기 말고 아침 브리핑만 끌까요?";
    expect(await answered("응", only, off)).toBe(0);
    expect(await answered("응", only, { action: "set_morning_briefing", hour: "off" })).toBe(1);
    const interests = (text: string) => ({ action: "set_interests", text });
    const stocks = "관심사를 축구, 주식으로 바꿀까요?";
    expect(await answered("응", stocks, interests("축구, 주식"))).toBe(1);
    for (const text of ["축구, 주식, 한빛상사", "주식", ""])
      expect(await answered("응", stocks, interests(text)), text).toBe(0);
    expect(await answered("응", "내일 우산 챙겨 드릴까요?", interests("우산"))).toBe(0);
    expect(await answered("응", "앞으로 이런 메일은 지울까요?", interests(""))).toBe(0);
    // A yes sent while the assistant was working answers something else.
    const late = await update("아니, 일정부터 보여 줘", { ...off, said: "응" }, undefined, {
      joined: "응",
      reply: "먼저 말 걸기를 끌까요?",
    });
    expect(late.asked).toEqual([]);
  });

  it("looks at the plan without being asked to change it", async () => {
    const { asked } = await update("오늘 뭐 해야 해?", { action: "list" });
    expect(asked).toEqual([["/plan", { account: "user-1", run: "run-1", action: "list" }]]);
  });

  it("passes on what the service says, and does not claim either way without an answer", async () => {
    const said = "할 일에 넣어 줘";
    const problem = "기한을 확인해 주세요.";
    const refusal = await update(said, { ...add, said, due: "내일" }, (_, res) =>
      res.writeHead(422).end(JSON.stringify({ problem })),
    );
    expect(refusal.result).toEqual({ error: problem });
    const answers: RequestListener[] = [
      (_, res) => res.writeHead(403).end("{}"),
      (_, res) => res.destroy(),
    ];
    for (const answer of answers) {
      const { result } = await update(said, { ...add, said }, answer);
      expect(result).toEqual({ error: expect.stringMatching(/not known/) });
    }
  });
});
