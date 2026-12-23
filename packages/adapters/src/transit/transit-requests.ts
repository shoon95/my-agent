import { cancelResponseBody, deadlineSignal, readResponseWithin } from "@rakazo/core";
import { getLogger } from "@rakazo/logging";
import { KOREA_OFFSET_MS } from "./seoul-fields.js";

const TIMEOUT_MS = 8_000;
const MAX_BYTES = 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * 두 서비스 모두 키 하나에 하루 1,000건을 준다. 수는 프로세스마다 메모리에서 세므로, 다시 켠 뒤에도
 * 쓸 몫이 남게 조금 앞에서 멈춘다. 한 질문은 많아야 9건이라 1분 상한은 되풀이 호출만 막는다.
 */
const DAILY_REQUESTS = 900;
const MINUTE_REQUESTS = 30;

type TransitFailure = "unavailable" | "limit" | "key";

/** 도착 정보를 받지 못한 까닭. 주소에는 키가, 물은 말에는 이동 정보가 있어 어느 쪽도 담지 않는다. */
export class TransitLookupError extends Error {
  constructor(
    readonly reason: TransitFailure,
    readonly code?: string,
  ) {
    super(`Transit lookup failed: ${reason}`);
    this.name = "TransitLookupError";
  }
}

const STATUS_FAILURES: Record<number, TransitFailure> = { 401: "key", 403: "key", 429: "limit" };

/** 한 서비스에 보내는 요청. 같은 물음은 잠깐 다시 쓰고, 상한에 닿으면 보내지 않는다. */
export class TransitRequests {
  /** 하루 상한만큼만 보내므로 담는 수도 그보다 늘지 않는다. */
  private readonly kept = new Map<string, { value: unknown; until: number }>();
  private readonly limits = [
    { span: DAY_MS, most: DAILY_REQUESTS, window: 0, used: 0 },
    { span: 60_000, most: MINUTE_REQUESTS, window: 0, used: 0 },
  ];

  constructor(private readonly service: string) {}

  /** 받은 답을 `read`로 읽는다. `read`가 읽지 못해 던진 답은 담아 두지 않는다. */
  async get<T>(
    url: URL,
    keepMs: number,
    read: (body: string) => T,
    signal: AbortSignal,
  ): Promise<T> {
    for (const [href, { until }] of this.kept) if (until <= Date.now()) this.kept.delete(href);
    const kept = this.kept.get(url.href);
    if (kept) return kept.value as T;
    try {
      this.spend(Date.now());
      const value = read(await this.load(url, signal));
      this.kept.set(url.href, { value, until: Date.now() + keepMs });
      return value;
    } catch (error) {
      signal.throwIfAborted();
      // fetch의 오류 글에는 키가 든 주소가 들어갈 수 있어 원래 오류를 붙이지 않는다.
      const failure =
        error instanceof TransitLookupError ? error : new TransitLookupError("unavailable");
      getLogger().warn("transit.lookup_failed", {
        "transit.service": this.service,
        reason: failure.reason,
        code: failure.code,
      });
      throw failure;
    }
  }

  private spend(now: number) {
    for (const limit of this.limits) {
      const window = Math.floor((now + KOREA_OFFSET_MS) / limit.span);
      if (limit.window !== window) Object.assign(limit, { window, used: 0 });
    }
    if (this.limits.some(({ used, most }) => used >= most))
      throw new TransitLookupError("limit", "own_limit");
    for (const limit of this.limits) limit.used += 1;
  }

  private async load(url: URL, signal: AbortSignal): Promise<string> {
    const bounded = deadlineSignal(TIMEOUT_MS, signal);
    const response = await fetch(url, { signal: bounded, redirect: "error" });
    if (!response.ok) {
      cancelResponseBody(response);
      throw new TransitLookupError(
        STATUS_FAILURES[response.status] ?? "unavailable",
        `HTTP ${response.status}`,
      );
    }
    const bytes = await readResponseWithin(response, {
      maxBytes: MAX_BYTES,
      tooLargeMessage: "Transit response is too large",
      signal: bounded,
    });
    return new TextDecoder().decode(bytes);
  }
}
