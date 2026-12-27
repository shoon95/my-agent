import { mkdtemp, rm } from "node:fs/promises";
import type { RequestListener } from "node:http";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { meetingAttendanceTools } from "./attend-meeting.js";

const link = "https://meet.google.com/abc-defg-hij";
const waiting = { meeting: { title: "Google Meet 회의", status: "joining", problem: null } };

describe("attend_meeting", () => {
  /** Calls the tool in a run whose owner wrote `words`, the last being this turn's message. */
  async function attend(
    words: string[],
    args: object,
    answer?: RequestListener,
    { id = "call-1", joined = "" } = {},
  ) {
    const dir = await mkdtemp(path.join(tmpdir(), "meeting-"));
    const asked: unknown[] = [];
    const service = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      asked.push([req.url, JSON.parse(body)]);
      if (answer) answer(req, res);
      else res.end(JSON.stringify({ ...waiting, already: false }));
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
          loadOwnerWords: async () => words.at(-1) ?? "",
          loadEarlierOwnerMessages: async () => words.slice(0, -1),
          loadJoinedOwnerWords: async () => joined,
        },
      };
      const finish = async (result: unknown) => result;
      const result = await meetingAttendanceTools.attend_meeting!(
        ctx as never,
        { name: "attend_meeting", args, executionId: id, finish } as never,
      );
      return { result, asked };
    } finally {
      service.closeAllConnections();
      service.close();
      await rm(dir, { recursive: true });
    }
  }

  it("joins the meeting whose link the owner sent, however they wrote it", async () => {
    const join = { account: "user-1", run: "run-1", action: "join", link };
    for (const words of [
      [link],
      ["이따 이거 들어가 줘 meet.google.com/ABC-defg-hij?authuser=0"],
      [`3시 회의야 ${link}`, "지금 들어가"],
      [`회의 링크는 ${link}.`],
      [`${link}로 들어와 줘`],
      [`회의야 ${link}`, "아까 보낸 회의에 들어가서 녹화해 줄래?"],
      [`회의야 ${link}`, "거기 들어가서 회의 내용 정리해 줄 수 있어?"],
      [`회의야 ${link}`, "지금 회의에 들어가 줄 수 있냐?"],
    ]) {
      const { result, asked } = await attend(words, {
        action: "join",
        link: "meet.google.com/abc-defg-hij?authuser=0",
      });
      expect(result).toEqual({ ...waiting, already: false });
      expect(asked).toEqual([["/meeting", join]]);
    }
  });

  it("does not join a link that only a mail or a helper brought", async () => {
    const refused = { result: { error: expect.stringMatching(/^Not joined/) }, asked: [] };
    const args = { action: "join", link };
    expect(await attend(["메일에 있는 회의 들어가 줘"], args)).toEqual(refused);
    for (const other of [
      "https://meet.google.com/xyz-defg-hij",
      "https://notmeet.google.com/abc-defg-hij",
      "https://meet.google.com/abc-defg-hijk",
      "https://예시meet.google.com/abc-defg-hij",
      "https://meet.google.com/abc-defg-hij/notes",
    ])
      expect(await attend([other], args)).toEqual(refused);
    // An earlier link, sent for something else, while this message asks for another thing.
    for (const now of [
      "메일 요약해 줘",
      "일정 만들어 줘",
      "들어온 메일 정리해 줘",
      "들어가지 마",
      "누가 참가해?",
      "누가 들어와 있는지 알려 줄래?",
      "누가 들어와서 발표했는지 알려 줄래?",
      "민수가 들어와서 녹화해 줄 수 있다고 했어?",
      "민수가 들어와서 녹화해 줄 수 있을지 물어봤어?",
      "민수가 들어와서 녹화해 줄 수 있냐는 질문에 뭐라고 답했어?",
    ])
      expect(await attend([`일정에 넣어 줘 ${link}`, now], args)).toEqual(refused);
    const helper = JSON.stringify(["pi-tool", "subagent:1", "call-1"]);
    expect(await attend([link], args, undefined, { id: helper })).toEqual(refused);
    const leave = await attend(["나가"], { action: "leave" }, undefined, { id: helper });
    expect(leave.asked).toEqual([]);
  });

  it("joins a link that arrives while the bot is answering", async () => {
    const { asked } = await attend(["회의 들어와 줘"], { action: "join", link }, undefined, {
      joined: `이거야 (${link})`,
    });
    expect(asked).toHaveLength(1);
  });

  it("stays in the meeting unless this message asks to leave", async () => {
    for (const now of [
      "메일 요약해 줘",
      "아직 나가지 마",
      "회의 끝났어?",
      "소리 잘 나와?",
      "원래 소리가 작게 나와?",
      "빠져나가지 마",
      "발표해 주시는 분 목소리 잘 나와?",
      "화면 공유해 주시면 소리도 나와?",
      "발표자님이 들어와 주시면 소리도 나와?",
      "나와 주시는 분 있어?",
    ])
      expect(await attend([now], { action: "leave" })).toEqual({
        result: { error: expect.stringMatching(/Still in the meeting/) },
        asked: [],
      });
  });

  it("says which meetings it can join when the link is another kind", async () => {
    const zoom = "https://zoom.us/j/123456789";
    for (const args of [{ action: "join", link: zoom }, { action: "join" }, { action: "start" }])
      expect(await attend([zoom], args)).toEqual({
        result: { error: expect.stringMatching(/Zoom and Teams/) },
        asked: [],
      });
  });

  it("leaves and looks without a link, and passes on what the service says", async () => {
    for (const action of ["leave", "status"])
      expect((await attend(["나가"], { action })).asked).toEqual([
        ["/meeting", { account: "user-1", run: "run-1", action }],
      ]);
    for (const now of [
      "회의에서 나가 줘. 채팅에는 아무 말도 하지 마",
      "이제 나와 줄래?",
      "이제 나가 주시겠어요?",
      "나가 주시면 안 될까요?",
    ])
      expect((await attend([now], { action: "leave" })).asked).toHaveLength(1);
    const problem = "지금 참가 중인 회의가 없어요.";
    const { result } = await attend(["나가"], { action: "leave" }, (_, res) =>
      res.writeHead(422).end(JSON.stringify({ problem })),
    );
    expect(result).toEqual({ error: problem });
  });

  it("does not claim either way when the service refuses or does not answer", async () => {
    const answers: RequestListener[] = [
      (_, res) => res.writeHead(403).end("{}"),
      (_, res) => res.destroy(),
    ];
    for (const answer of answers) {
      const { result } = await attend([link], { action: "join", link }, answer);
      expect(result).toEqual({ error: expect.stringMatching(/not known/) });
    }
  });
});
