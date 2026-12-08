import type { ChatEvent } from './chat.ts';
import type { Db } from './db.ts';
import { HttpError } from './http.ts';

export const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
const MAX_TOKEN_LENGTH = 200;
/** Expo가 한 요청에 받는 알림 수 */
const CHUNK_SIZE = 100;
const TIMEOUT_MS = 10_000;
const PREVIEW_CHARS = 80;

/** 폰에 보낼 알림 한 건. data는 앱이 눌렀을 때 어느 화면을 열지 정하는 데 쓴다. */
export type PushMessage = { title: string; body: string; data: Record<string, unknown> };

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** Expo 푸시 토큰 모양인지(`ExponentPushToken[...]` 또는 `ExpoPushToken[...]`) */
export function isExpoPushToken(s: unknown): s is string {
  return (
    typeof s === 'string' && s.length <= MAX_TOKEN_LENGTH && /^Expo(nent)?PushToken\[[^\]\s]+\]$/.test(s)
  );
}

/**
 * 로그인 세션마다 푸시 토큰 하나. 세션이 지워지면(로그아웃) 토큰도 함께 지워진다(ON DELETE CASCADE).
 * 다른 세션이 갖고 있던 토큰을 등록하면(같은 폰에서 다시 로그인) 이 세션으로 옮긴다.
 */
export class PushTokens {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  register(userId: number, sessionHash: string, token: string, now = Date.now()): void {
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM push_tokens WHERE session_hash = ? OR token = ?').run(sessionHash, token);
      this.db
        .prepare('INSERT INTO push_tokens(token, session_hash, user_id, created_at) VALUES (?, ?, ?, ?)')
        .run(token, sessionHash, userId, now);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      // 본문을 읽는 사이 같은 세션이 로그아웃했으면 세션이 없다. 서버 오류가 아니라 로그인이 필요한 경우다.
      if (e instanceof Error && /FOREIGN KEY constraint failed/.test(e.message))
        throw new HttpError(401, 'unauthorized', '로그인이 필요해요.');
      throw e;
    }
  }

  unregister(sessionHash: string): void {
    this.db.prepare('DELETE FROM push_tokens WHERE session_hash = ?').run(sessionHash);
  }

  forUser(userId: number): string[] {
    return (
      this.db.prepare('SELECT token FROM push_tokens WHERE user_id = ? ORDER BY created_at').all(userId) as {
        token: string;
      }[]
    ).map((r) => r.token);
  }

  remove(token: string): void {
    this.db.prepare('DELETE FROM push_tokens WHERE token = ?').run(token);
  }
}

type Ticket = { status?: string; details?: { error?: string } };

/**
 * Expo 푸시 서비스로 알림을 보낸다. 실패는 로그만 남기고 던지지 않는다(대화를 멈추지 않게).
 * 로그에는 토큰과 알림 내용을 남기지 않는다. 더는 없는 기기(DeviceNotRegistered) 토큰은 지운다.
 */
export class PushSender {
  private readonly tokens: PushTokens;
  private readonly fetch: FetchLike;
  private readonly accessToken: string | undefined;

  constructor(tokens: PushTokens, opts: { fetch?: FetchLike; accessToken?: string } = {}) {
    this.tokens = tokens;
    this.fetch = opts.fetch ?? ((url, init) => fetch(url, init));
    this.accessToken = opts.accessToken;
  }

  /** 이 회원의 모든 기기에 알린다. 등록한 기기가 없으면 아무것도 하지 않는다. */
  async notify(userId: number, msg: PushMessage): Promise<void> {
    try {
      await this.send(this.tokens.forUser(userId), msg);
    } catch (e) {
      console.warn('푸시 전송 실패:', (e as Error).name);
    }
  }

  async send(tokens: string[], msg: PushMessage): Promise<void> {
    const chunks: string[][] = [];
    for (let i = 0; i < tokens.length; i += CHUNK_SIZE) chunks.push(tokens.slice(i, i + CHUNK_SIZE));
    await Promise.all(chunks.map((chunk) => this.sendChunk(chunk, msg)));
  }

  private async sendChunk(tokens: string[], msg: PushMessage): Promise<void> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json',
    };
    if (this.accessToken) headers.authorization = `Bearer ${this.accessToken}`;
    try {
      const r = await this.fetch(EXPO_PUSH_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify(tokens.map((to) => ({ to, sound: 'default', ...msg }))),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!r.ok) {
        console.warn('푸시 전송 실패: HTTP', r.status);
        return;
      }
      const tickets = ((await r.json()) as { data?: Ticket[] }).data ?? [];
      tickets.forEach((t, i) => {
        if (t?.status !== 'error') return;
        const token = tokens[i];
        if (t.details?.error === 'DeviceNotRegistered' && token) this.tokens.remove(token);
        else console.warn('푸시 전송 실패:', t.details?.error ?? 'unknown');
      });
    } catch (e) {
      console.warn('푸시 전송 실패:', (e as Error).name);
    }
  }
}

export type PushContext = { botName: string; connected: boolean; botId: string; runId: number };

/**
 * 대화 이벤트에 알림을 보낼지 정한다. 승인 요청은 늘, 답(done)·실패(실행이 failed로 끝남)는 앱이 이벤트 채널에 붙어 있지 않을 때만.
 * 답과 실패는 실행마다 한 번씩만 일어나므로 따로 중복을 막지 않는다.
 * 승인 알림에는 도구 입력을 넣지 않는다(민감할 수 있고 Expo·Apple·Google을 거친다).
 */
export function pushFor(e: ChatEvent, ctx: PushContext): PushMessage | null {
  if (e.type === 'approval') {
    if (e.approval.status !== 'pending') return null;
    return {
      title: `${ctx.botName} 승인 요청`,
      body: `${e.approval.tool} 실행을 승인해 주세요`,
      data: { type: 'approval', approvalId: e.approval.id, botId: e.approval.botId },
    };
  }
  if (ctx.connected) return null;
  if (e.type === 'done') {
    return {
      title: ctx.botName,
      body: preview(e.message.text) || '답이 왔어요.',
      data: { type: 'reply', botId: ctx.botId, runId: ctx.runId },
    };
  }
  // 실행 중 error 이벤트가 나도 결국 답이 나올 수 있다. 실패 알림은 실행이 failed로 끝났을 때만 한 번 보낸다.
  if (e.type === 'run' && e.run.status === 'failed') {
    return {
      title: ctx.botName,
      body: '답을 만들지 못했어요.',
      data: { type: 'error', botId: ctx.botId, runId: ctx.runId },
    };
  }
  return null;
}

/** 한 줄로 줄이고 앞 80자만. 잘랐으면 …을 붙인다. */
export function preview(text: string): string {
  const chars = [...text.replace(/\s+/g, ' ').trim()];
  return chars.length > PREVIEW_CHARS ? `${chars.slice(0, PREVIEW_CHARS).join('')}…` : chars.join('');
}
