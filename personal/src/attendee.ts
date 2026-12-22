import { readFileSync } from "node:fs";
import { get } from "node:http";
import { Problem, botBody, storageURL } from "./domain";
import type { MeetingJoinRequest } from "../../packages/adapter-kit/src/meetings";

export type Bot = {
  id: string;
  state: string;
  recording_state: string;
  deduplication_key: string;
};
export class Attendee {
  constructor(private readonly file: string) {}
  async api(path: string, body?: object): Promise<any> {
    const token = readFileSync(this.file, "utf8").trim();
    if (!token) throw new Problem("회의 참가 서비스의 연결을 확인해 주세요.");
    const res = await fetch("http://127.0.0.1:18492/api/v1/bots" + path, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: "Token " + token,
        "Content-Type": "application/json",
      },
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok)
      throw new Problem(
        "회의 참가 서비스가 요청을 처리하지 못했어요. (" + res.status + ")",
      );
    const data = await res.text();
    return data.trim() ? JSON.parse(data) : {};
  }
  async available() {
    try {
      await this.api("?limit=1");
      return true;
    } catch {
      return false;
    }
  }
  async join({
    meetingUrl,
    sessionId,
    proactive,
  }: Pick<MeetingJoinRequest, "meetingUrl" | "sessionId"> & {
    proactive?: boolean;
  }): Promise<Bot> {
    return this.api("", botBody(meetingUrl, sessionId, proactive));
  }
  async find(key: string): Promise<Bot | undefined> {
    const data = await this.api(
      "?deduplication_key=" + encodeURIComponent(key),
    );
    return (Array.isArray(data) ? data : data.results).find(
      (b: Bot) => b.deduplication_key === key,
    );
  }
  path(id: string) {
    if (!/^bot_[a-zA-Z0-9]+$/.test(id)) throw new Problem("회의 식별 오류");
    return "/" + id;
  }
  async status(id: string): Promise<Bot> {
    return this.api(this.path(id));
  }
  async sendMessage(id: string, message: string) {
    await this.api(this.path(id) + "/send_chat_message", {
      to: "everyone",
      message,
    });
  }
  async leave(id: string) {
    return this.api(this.path(id) + "/leave", {});
  }
  async erase(id: string) {
    return this.api(this.path(id) + "/delete_data", {});
  }
  async recording(id: string) {
    const { url } = await this.api(this.path(id) + "/recording");
    const path = storageURL(url);
    return new Promise<import("node:http").IncomingMessage>(
      (resolve, reject) => {
        const req = get(
          {
            host: "127.0.0.1",
            port: 18493,
            path,
            headers: { Host: "storage:8333" },
          },
          (res) => {
            if (res.statusCode === 200) resolve(res);
            else {
              res.resume();
              reject(new Problem("녹화를 읽지 못했어요."));
            }
          },
        );
        req.setTimeout(30000, () => req.destroy(new Error("timeout")));
        req.on("error", reject);
      },
    );
  }
}

export type ChatEvent = {
  id: string;
  text: string;
  sender_name: string;
  sender_uuid: string;
  timestamp_ms: number;
};
export async function chats(
  client: Attendee,
  id: string,
  since: number,
): Promise<ChatEvent[]> {
  const path = client.path(id) + "/chat_messages";
  const params = new URLSearchParams({
    updated_after: new Date(since).toISOString(),
  });
  const list: ChatEvent[] = [];
  for (let i = 0; i < 20; i++) {
    const page = await client.api(path + "?" + params);
    list.push(...(Array.isArray(page) ? page : page.results));
    if (!page.next) return list;
    const cursor = new URL(page.next).searchParams.get("cursor");
    if (!cursor) throw new Error("chat page");
    params.set("cursor", cursor);
  }
  throw new Error("chat limit");
}
export function requestInChat(msg: ChatEvent) {
  if (!msg || typeof msg.text !== "string") return null;
  const match = /^\s*@비서(?:[,:，\s]+)([\s\S]{1,2000})$/u.exec(msg.text);
  if (!match || !match[1].trim() || !msg.id) return null;
  return {
    sender: (msg.sender_name?.trim() || "참석자").slice(0, 100),
    senderId: msg.sender_uuid || "",
    text: match[1].trim(),
  };
}

export function uniqueHost(page: unknown): string | null {
  if (!page || typeof page !== "object") return null;
  const entry = page as {
    results?: unknown[];
    previous?: unknown;
    next?: unknown;
  };
  if (entry.previous || entry.next) return null;
  const list = Array.isArray(page) ? page : entry.results;
  if (!Array.isArray(list)) return null;
  const hosts = list.filter((p) => p?.is_host === true);
  const first = hosts[0];
  if (
    hosts.length !== 1 ||
    first.is_the_bot === true ||
    typeof first.uuid !== "string" ||
    !first.uuid.trim()
  )
    return null;
  return first.uuid;
}
export async function currentHost(client: Attendee, bot: string) {
  try {
    return uniqueHost(await client.api(client.path(bot) + "/participants"));
  } catch {
    return null;
  }
}
