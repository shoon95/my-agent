import { Backoff } from './backoff.ts';
import { type SseEvent, SseParser } from './sse.ts';

/** 정상 종료(SIGINT·SIGTERM) */
export const EXIT_OK = 0;
/** 토큰이 틀렸거나 다시 만들어졌다. 다시 시도해도 소용없으니 멈춘다. */
export const EXIT_BAD_TOKEN = 2;
/** hello를 받기 전에 쓰는 하트비트 간격(서버 기본값과 같다) */
export const DEFAULT_HEARTBEAT_SEC = 30;
/** 하트비트 요청 하나를 기다리는 최대 시간 */
export const HEARTBEAT_TIMEOUT_MS = 10_000;
export const BAD_TOKEN_MESSAGE = '작업자 토큰이 맞지 않아요. 앱에서 토큰을 다시 받아 설정해 주세요.';

type Timer = unknown;

/** 바깥 세계. 테스트에서 시간·fetch·타이머를 바꿔 끼운다. */
export type ClientDeps = {
  url: string;
  token: string;
  fetch: typeof fetch;
  setTimeout: (fn: () => void, ms: number) => Timer;
  clearTimeout: (t: Timer | undefined) => void;
  log: (line: string) => void;
  info: () => Record<string, unknown>;
  random?: () => number;
  backoff?: { baseMs?: number; maxMs?: number };
  /** hello 말고 스트림으로 온 이벤트. 다음 이슈에서 작업 받기를 여기에 붙인다. 없으면 로그만 남긴다. */
  onEvent?: (name: string, data: string) => void;
};

/**
 * 작업자 연결. 스트림(GET /v1/worker/stream)을 열어 두고, 끊기면 백오프로 다시 연결한다.
 * hello를 받으면 그 간격으로 하트비트(POST /v1/worker/heartbeat)를 보낸다. 하트비트는 스트림과 따로 돈다.
 * run()은 끝날 때의 종료 코드로 풀린다: stop()이면 0, 토큰이 틀리면(401) 2.
 */
export class WorkerClient {
  private readonly d: ClientDeps;
  private readonly backoff: Backoff;
  private readonly done = Promise.withResolvers<number>();
  private stopped = false;
  private heartbeatSec = DEFAULT_HEARTBEAT_SEC;
  private stream: AbortController | undefined;
  private watchdog: Timer | undefined;
  private beatTimer: Timer | undefined;
  private beatAbort: AbortController | undefined;
  private beatFailing = false;
  private sleepTimer: Timer | undefined;
  private wake: (() => void) | undefined;

  constructor(deps: ClientDeps) {
    this.d = deps;
    this.backoff = new Backoff({ ...deps.backoff, random: deps.random });
  }

  run(): Promise<number> {
    void this.loop();
    return this.done.promise;
  }

  /** 지금 스트림을 끊고 다시 붙는다(서버가 맡긴 작업을 다시 보내 맞추려고). */
  reconnect(): void {
    if (this.stopped) return;
    this.d.log('서버와 다시 맞추려고 연결을 다시 열어요.');
    this.stream?.abort();
  }

  /** 타이머와 연결을 모두 정리하고 run()을 0으로 끝낸다. */
  stop(): void {
    this.end(EXIT_OK, '종료해요.');
  }

  private end(code: number, line: string): void {
    if (this.stopped) return;
    this.stopped = true;
    for (const t of [this.watchdog, this.beatTimer, this.sleepTimer]) this.d.clearTimeout(t);
    this.watchdog = this.beatTimer = this.sleepTimer = undefined;
    this.stream?.abort();
    this.beatAbort?.abort();
    this.wake?.();
    this.d.log(line);
    this.done.resolve(code);
  }

  private async loop(): Promise<void> {
    while (!this.stopped) {
      const reason = await this.connectOnce();
      if (this.stopped) return;
      const ms = this.backoff.next();
      this.d.log(`끊김(${reason}). ${(ms / 1000).toFixed(1)}초 뒤 다시 연결해요.`);
      await this.sleep(ms);
    }
  }

  /** 스트림 하나를 열고 끊길 때까지 읽는다. 끊긴 이유를 돌려준다. */
  private async connectOnce(): Promise<string> {
    const ctrl = new AbortController();
    this.stream = ctrl;
    let silent = false;
    // 연결 대기와 읽기 모두 heartbeatSec×3 동안 아무것도 오지 않으면 끊긴 것으로 본다.
    const arm = () => {
      this.d.clearTimeout(this.watchdog);
      this.watchdog = this.d.setTimeout(() => {
        silent = true;
        ctrl.abort();
      }, this.heartbeatSec * 3000);
    };
    arm();
    try {
      const res = await this.d.fetch(`${this.d.url}/v1/worker/stream`, {
        headers: { authorization: `Bearer ${this.d.token}`, accept: 'text/event-stream' },
        signal: ctrl.signal,
      });
      if (res.status === 401) {
        await res.body?.cancel();
        this.end(EXIT_BAD_TOKEN, BAD_TOKEN_MESSAGE);
        return 'unauthorized';
      }
      if (!res.ok || !res.body) {
        await res.body?.cancel();
        return `HTTP ${res.status}`;
      }
      const parser = new SseParser();
      for await (const text of res.body.pipeThrough(new TextDecoderStream())) {
        for (const ev of parser.push(text)) this.dispatch(ev);
        if (this.stopped) break;
        arm();
      }
      return '서버가 연결을 닫음';
    } catch (e) {
      if (silent) return `${this.heartbeatSec * 3}초 동안 응답 없음`;
      return errorText(e);
    } finally {
      this.d.clearTimeout(this.watchdog);
      this.watchdog = undefined;
      if (this.stream === ctrl) this.stream = undefined;
    }
  }

  private dispatch(ev: SseEvent): void {
    if (ev.event === 'hello') this.hello(ev.data);
    else if (this.d.onEvent) this.d.onEvent(ev.event, ev.data);
    else this.d.log(`아직 처리하지 않는 이벤트를 받았어요: ${ev.event} (${ev.data.length}자)`);
  }

  /** 연결됨. 백오프를 처음으로 돌리고, 하트비트를 바로 한 번 보낸 뒤 hello의 간격으로 이어 간다. */
  private hello(data: string): void {
    let body: { workerId?: unknown; heartbeatSec?: unknown } = {};
    try {
      body = JSON.parse(data) as typeof body;
    } catch {}
    const sec = body.heartbeatSec;
    this.heartbeatSec =
      typeof sec === 'number' && Number.isFinite(sec) && sec > 0 && sec <= 3600 ? sec : DEFAULT_HEARTBEAT_SEC;
    this.backoff.reset();
    this.d.log(`연결됨: ${this.d.url} (작업자 #${String(body.workerId)}, 하트비트 ${this.heartbeatSec}초)`);
    this.d.clearTimeout(this.beatTimer);
    void this.beat();
  }

  private async beat(): Promise<void> {
    if (this.stopped) return;
    this.beatTimer = this.d.setTimeout(() => void this.beat(), this.heartbeatSec * 1000);
    this.beatAbort?.abort();
    const ctrl = new AbortController();
    this.beatAbort = ctrl;
    const timeout = this.d.setTimeout(() => ctrl.abort(), HEARTBEAT_TIMEOUT_MS);
    try {
      const res = await this.d.fetch(`${this.d.url}/v1/worker/heartbeat`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.d.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ info: this.d.info() }),
        signal: ctrl.signal,
      });
      await res.body?.cancel();
      if (res.status === 401) return this.end(EXIT_BAD_TOKEN, BAD_TOKEN_MESSAGE);
      if (!res.ok) return this.beatFailed(`HTTP ${res.status}`);
      if (this.beatFailing) this.d.log('하트비트가 다시 들어가요.');
      this.beatFailing = false;
    } catch (e) {
      // 다음 하트비트가 앞선 요청을 끊은 경우는 실패로 치지 않는다.
      if (!this.stopped && this.beatAbort === ctrl) this.beatFailed(errorText(e));
    } finally {
      this.d.clearTimeout(timeout);
      if (this.beatAbort === ctrl) this.beatAbort = undefined;
    }
  }

  /** 실패가 이어지는 동안에는 처음 한 번만 남긴다. */
  private beatFailed(reason: string): void {
    if (!this.beatFailing) this.d.log(`하트비트 실패(${reason}). ${this.heartbeatSec}초 뒤 다시 보내요.`);
    this.beatFailing = true;
  }

  private sleep(ms: number): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.wake = resolve;
    this.sleepTimer = this.d.setTimeout(resolve, ms);
    return promise;
  }
}

/** 오류 한 줄. fetch 오류는 원인(ECONNREFUSED 등)을 함께 쓴다. */
function errorText(e: unknown): string {
  const err = e as { message?: string; cause?: { code?: string; message?: string } };
  const cause = err.cause?.code ?? err.cause?.message;
  return cause ? `${err.message}: ${cause}` : String(err.message ?? e);
}
