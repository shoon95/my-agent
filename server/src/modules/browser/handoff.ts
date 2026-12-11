import { AppError } from '../../core/errors.ts';
import type { PushMessage } from '../push/service.ts';
import type { BrowserProfile, HumanInput, ScreenFrame } from './manager.ts';

/**
 * 봇 브라우저 넘겨받기. 캡차처럼 봇이 못 넘는 화면에서 봇이 사람에게 브라우저를 넘기고,
 * 사람은 앱에서 화면을 보며 직접 누르고 입력한 뒤 돌려준다.
 * pending(사람이 잡기를 기다림) → active(사람이 조작 중) → returned·idle·expired·closed, 또는 pending → denied·expired.
 * 상태는 메모리에만 둔다: 기다리는 봇 실행이 메모리에 있어서, 서버가 다시 뜨면 이어 갈 것이 없다.
 * 사람이 넣은 글은 요청·이벤트·로그·DB에 남기지 않는다.
 */

/** 아무도 잡지 않으면 닫는 시간 */
export const HANDOFF_WAIT_MS = 10 * 60_000;
/** 사람 입력이 이만큼 없으면 봇에게 돌려준다. */
export const HANDOFF_IDLE_MS = 60_000;
/** 한 번 잡고 조작할 수 있는 시간 상한(봇 실행이 끝없이 기다리지 않게) */
export const HANDOFF_MAX_HOLD_MS = 10 * 60_000;
/** 회원당 동시에 열린(기다리거나 잡힌) 넘겨받기 수. 잡힌 것은 회원당 1개. */
export const MAX_OPEN_HANDOFFS = 3;
/** 목록에 남길 끝난 넘겨받기 수(회원당) */
const KEEP_ENDED = 20;
const MAX_TEXT = 500;
/** 사람이 누를 수 있는 키. 글자는 text로 넣는다. */
export const HANDOFF_KEYS: readonly string[] = [
  ...['Enter', 'Backspace', 'Delete', 'Tab', 'Escape', 'Home', 'End', 'PageUp', 'PageDown'],
  ...['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'],
];

const ENDS = ['returned', 'denied', 'idle', 'expired', 'closed'] as const;
export const HANDOFF_STATUSES = ['pending', 'active', ...ENDS] as const;
export type HandoffStatus = (typeof HANDOFF_STATUSES)[number];

/** 넘겨받기 한 건. reason은 봇이 쓴 글, site·title은 요청할 때 지금 탭(페이지가 정한 글이라 참고로만). */
export type Handoff = {
  id: number;
  runId: number | null;
  botId: string;
  reason: string;
  site: string;
  title: string;
  status: HandoffStatus;
  createdAt: number;
  /** 이때까지 아무도 잡지 않으면 expired */
  expiresAt: number;
  startedAt: number | null;
  lastInputAt: number | null;
  endedAt: number | null;
};

export type HandoffEvent = { type: 'browser_handoff'; handoff: Handoff };
/** 넘겨받기에 쓰는 브라우저 기능(테스트는 가짜를 준다) */
export type HandoffBrowser = Pick<
  BrowserProfile,
  'closed' | 'hold' | 'release' | 'humanInput' | 'screencast'
>;
type Screen = { stop: () => Promise<void>; end: (h: Handoff) => void };
/** screens는 지금까지 연 화면 요청 수(가장 최근 요청만 화면을 갖는다). */
type Entry = {
  h: Handoff;
  browser: HandoffBrowser;
  resolve: (h: Handoff) => void;
  screen?: Screen;
  screens: number;
};

let lastId = 0;
const OPEN = new Set<HandoffStatus>(['pending', 'active']);

/** 한 회원의 넘겨받기. 시간 검사(sweep)는 열린 것이 있는 동안 1초마다 돈다. now는 테스트가 주입한다. */
export class HandoffService {
  private readonly entries = new Map<number, Entry>();
  private readonly now: () => number;
  private readonly notify: (e: HandoffEvent) => void;
  private ticker?: NodeJS.Timeout;

  constructor(opts: { now?: () => number; notify?: (e: HandoffEvent) => void } = {}) {
    this.now = opts.now ?? Date.now;
    this.notify = opts.notify ?? (() => {});
  }

  /** 봇이 넘겨받기를 요청하고, 끝날 때까지(돌려받음·거절·무입력·만료·닫힘) 기다린다. */
  ask(input: {
    browser: HandoffBrowser;
    runId: number | null;
    botId: string;
    reason: string;
    site: string;
    title: string;
  }): Promise<Handoff> {
    const open = [...this.entries.values()].filter((e) => OPEN.has(e.h.status));
    if (open.some((e) => e.browser === input.browser))
      throw new AppError('conflict', 'handoff_open', '이 브라우저는 이미 넘겨받기를 요청했어요.');
    if (open.length >= MAX_OPEN_HANDOFFS)
      throw new AppError(
        'too_many',
        'too_many_handoffs',
        `넘겨받기 요청은 동시에 ${MAX_OPEN_HANDOFFS}개까지예요.`,
      );
    const now = this.now();
    const { browser, runId, botId, reason, site, title } = input;
    const h: Handoff = {
      ...{ id: ++lastId, runId, botId, reason: reason.slice(0, 200), site, title, status: 'pending' },
      ...{
        createdAt: now,
        expiresAt: now + HANDOFF_WAIT_MS,
        startedAt: null,
        lastInputAt: null,
        endedAt: null,
      },
    };
    return new Promise((resolve) => {
      this.entries.set(h.id, { h, browser, resolve, screens: 0 });
      this.prune();
      this.emit(h);
      this.ticker ??= setInterval(() => this.sweep(), 1000);
      this.ticker.unref();
    });
  }

  list(status?: HandoffStatus): Handoff[] {
    return [...this.entries.values()]
      .map((e) => ({ ...e.h }))
      .filter((h) => !status || h.status === status)
      .reverse();
  }

  get(id: number): Handoff | undefined {
    const h = this.entries.get(id)?.h;
    return h && { ...h };
  }

  /** 잡힌(active) 넘겨받기. 없으면 not_found, 잡기 전이면 not_active, 끝났으면 already_decided. */
  active(id: number): Handoff {
    return { ...this.entry(id, 'active').h };
  }

  /** 사람이 잡는다. 회원당 하나만 잡을 수 있다. 그동안 봇의 브라우저 도구는 거절된다. */
  start(id: number): Handoff {
    const e = this.entry(id, 'pending');
    if ([...this.entries.values()].some((x) => x.h.status === 'active'))
      throw new AppError('conflict', 'handoff_busy', '이미 조작 중인 브라우저가 있어요. 먼저 돌려주세요.');
    if (e.browser.closed) return this.end(e, 'closed');
    const now = this.now();
    Object.assign(e.h, { status: 'active', startedAt: now, lastInputAt: now });
    e.browser.hold(id);
    this.emit(e.h);
    return { ...e.h };
  }

  /**
   * 사람 입력 한 번. 검사를 먼저 하고, 넣으면 무입력 시간을 다시 잰다(아직 잡혀 있을 때만). 오류 글에 입력 글을 넣지 않는다.
   * 입력이 차례를 기다리는 동안 넘겨받기가 끝나면 브라우저가 넣지 않고, 이미 끝난 넘겨받기로 답한다.
   */
  async input(id: number, body: unknown): Promise<Handoff> {
    const input = parseInput(body);
    const e = this.entry(id, 'active');
    if (e.browser.closed) return this.end(e, 'closed');
    try {
      await e.browser.humanInput(input, id);
    } catch (err) {
      throw e.h.status === 'active' ? err : ENDED();
    }
    if (e.h.status === 'active') e.h.lastInputAt = this.now();
    return { ...e.h };
  }

  /** 사람이 돌려준다. */
  done(id: number): Handoff {
    return this.end(this.entry(id, 'active'), 'returned');
  }

  /** 사람이 거절한다(잡기 전이나 조작 중에). */
  deny(id: number): Handoff {
    const e = this.entry(id);
    if (!OPEN.has(e.h.status)) throw ENDED();
    return this.end(e, 'denied');
  }

  /**
   * 잡힌 넘겨받기의 화면을 흘린다. 같은 넘겨받기에 화면은 하나만: 새로 열면 앞의 것을 멈추고 end를 부른다
   * (동시에 들어와도 가장 나중 요청만 남는다). 넘겨받기가 끝나도 end를 부르고 screencast를 멈춘다.
   * end로 받은 넘겨받기가 아직 active면 다른 화면으로 바뀐 것이다. 돌려준 함수는 연결이 끊길 때 부른다.
   */
  async screen(
    id: number,
    on: { frame: (f: ScreenFrame) => void; end: (h: Handoff) => void },
  ): Promise<() => Promise<void>> {
    const e = this.entry(id, 'active');
    const seq = ++e.screens;
    await this.closeScreen(e);
    const stop = await e.browser.screencast(on.frame);
    const screen = { stop, end: on.end };
    if (e.h.status !== 'active' || e.screens !== seq) {
      await stop();
      on.end({ ...e.h });
    } else e.screen = screen;
    return async () => {
      if (e.screen === screen) e.screen = undefined;
      await stop();
    };
  }

  /** 시간 검사: 아무도 안 잡음·조작 시간 상한은 expired, 1분 무입력은 idle. */
  sweep(): void {
    const now = this.now();
    for (const e of this.entries.values()) {
      const { status, expiresAt, startedAt, lastInputAt } = e.h;
      if (e.browser.closed && OPEN.has(status)) this.end(e, 'closed');
      else if (status === 'pending' && now >= expiresAt) this.end(e, 'expired');
      else if (status === 'active' && now - (startedAt ?? now) >= HANDOFF_MAX_HOLD_MS) this.end(e, 'expired');
      else if (status === 'active' && now - (lastInputAt ?? now) >= HANDOFF_IDLE_MS) this.end(e, 'idle');
    }
    if (![...this.entries.values()].some((e) => OPEN.has(e.h.status))) {
      clearInterval(this.ticker);
      this.ticker = undefined;
    }
  }

  private end(e: Entry, status: HandoffStatus): Handoff {
    if (e.h.status === 'active') e.browser.release();
    Object.assign(e.h, { status, endedAt: this.now() });
    const h = { ...e.h };
    void this.closeScreen(e);
    this.emit(h);
    e.resolve(h);
    return h;
  }

  /** 지금 화면을 닫는다: 연결 쪽에 end(지금 상태)를 알리고 screencast를 멈춘다. */
  private async closeScreen(e: Entry) {
    const s = e.screen;
    e.screen = undefined;
    if (!s) return;
    s.end({ ...e.h });
    await s.stop().catch(() => {});
  }

  /** 이 회원의 넘겨받기(다른 회원 것은 없는 것으로). status를 주면 그 상태여야 한다. */
  private entry(id: number, status?: HandoffStatus): Entry {
    const e = this.entries.get(id);
    if (!e) throw new AppError('not_found', 'not_found', '없는 넘겨받기예요.');
    if (status && e.h.status !== status)
      throw status === 'pending' || !OPEN.has(e.h.status)
        ? ENDED()
        : new AppError('conflict', 'not_active', '먼저 넘겨받기를 시작해 주세요.');
    return e;
  }

  private prune() {
    const ended = [...this.entries.values()].filter((e) => !OPEN.has(e.h.status));
    for (const e of ended.slice(0, Math.max(0, ended.length - KEEP_ENDED))) this.entries.delete(e.h.id);
  }

  private emit(h: Handoff) {
    try {
      this.notify({ type: 'browser_handoff', handoff: { ...h } });
    } catch (err) {
      console.error('넘겨받기 알림 실패:', (err as Error).name);
    }
  }
}

const ENDED = () => new AppError('conflict', 'already_decided', '이미 시작했거나 끝난 넘겨받기예요.');
const bad = (message: string) => new AppError('invalid', 'bad_input', message);
const ratio = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;

/** 앱이 보낸 입력 검사. 오류 글에 입력 글을 넣지 않는다. */
export function parseInput(body: unknown): HumanInput {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  if (b.type === 'click') {
    if (!ratio(b.x) || !ratio(b.y)) throw bad('x·y는 화면 비율(0~1) 숫자예요.');
    return { type: 'click', x: b.x as number, y: b.y as number };
  }
  if (b.type === 'text') {
    const t = b.text;
    // biome-ignore lint/suspicious/noControlCharactersInRegex: 줄바꿈·제어 문자는 key로만 보낸다.
    if (typeof t !== 'string' || !t || t.length > MAX_TEXT || /[\u0000-\u001f\u007f]/.test(t))
      throw bad(`글은 제어 문자 없이 1~${MAX_TEXT}자예요(Enter·Tab은 key로 보내요).`);
    return { type: 'text', text: t };
  }
  if (b.type === 'key') {
    if (typeof b.key !== 'string' || !HANDOFF_KEYS.includes(b.key))
      throw bad(`key는 ${HANDOFF_KEYS.join(', ')} 중 하나예요.`);
    return { type: 'key', key: b.key };
  }
  if (b.type === 'scroll') {
    const dy = b.dy;
    if (typeof dy !== 'number' || !Number.isFinite(dy) || !dy || Math.abs(dy) > 3)
      throw bad('dy는 화면 높이 배수(-3~3, 0 아님)예요.');
    return { type: 'scroll', dy };
  }
  throw bad("type은 'click', 'text', 'key', 'scroll' 중 하나예요.");
}

/** 푸시 알림. 봇이 쓴 이유·사이트는 싣지 않는다(잠금 화면과 Expo·Apple·Google을 거친다). */
export function handoffPush(e: HandoffEvent, botName: string): PushMessage | null {
  if (e.handoff.status !== 'pending') return null;
  return {
    title: `${botName} 브라우저 도움 요청`,
    body: '봇이 넘지 못한 화면이 있어요. 직접 조작해 주세요',
    data: { type: 'browser_handoff', handoffId: e.handoff.id, botId: e.handoff.botId },
  };
}
