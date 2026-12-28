import type {
  BrowserActResult,
  BrowserActStep,
  BrowserSnapshotResult,
  ComputerRef,
} from "@rakazo/adapter-kit";
import { pollUntil, retry } from "@rakazo/core";
import { getLogger } from "@rakazo/logging";
import type { RunContext } from "../../runs/assembly/run-context.js";
import { addRunSecrets } from "../../runs/assembly/run-context.js";
import { passwordRedactionForms } from "../vault/vault-redaction.js";
import { pageKey, setKeyPage } from "./new-key-lock.js";
import type { KeyPage } from "./new-key-page.js";

const READ_EVERY_MS = 700;
/** 도우미는 10초 넘게 답이 없는 요청을 기다리지 않고 다 불러왔다고 한다. 다 읽은 화면 사이가 이만큼 벌어지면 믿지 않는다. */
const LOADING_GIVES_UP_MS = 10_000;
const LEAVE_MS = 20_000;

/**
 * 키가 보일 수 있는 화면에서 떠난다. 멈춘 실행에서도 떠나야 하므로 실행의 신호를 쓰지 않는다.
 * 끝내 못 떠나면 봇이 다른 화면을 열 때까지 이 컴퓨터의 화면 도구가 막혀 있다.
 */
async function leaveKeyPage(
  ctx: RunContext,
  computer: ComputerRef,
  origin: string,
  shown: ReadonlySet<string>,
  find: (page: KeyPage) => string[],
) {
  const leave = async () => {
    const signal = AbortSignal.timeout(LEAVE_MS);
    const page = await ctx.providers.browser.navigate(
      computer,
      { url: `${origin}/`, signal },
      { ...ctx.context, signal },
    );
    if (page.error || page.fallback) throw new Error("The page did not open");
    if (find(page).some((key) => shown.has(key))) throw new Error("The key is still shown");
    return page;
  };
  try {
    const left = await retry(leave, { attempts: 2, delayMs: 0, retryable: () => true });
    await setKeyPage(ctx, null);
    ctx.state.pageUrl = left.url;
    ctx.state.pageUrlUncertain = false;
  } catch (error) {
    getLogger().warn("could not leave the page showing a new key", {
      errorName: error instanceof Error ? error.name : typeof error,
    });
  }
}

/**
 * 화면을 잠그고 단추를 누른 뒤, 새로 나온 값을 읽고 그 화면을 떠난다. 읽은 값은 모두 실행의 비밀로 가린다.
 * `complete`는 화면을 끝까지 읽었다는 뜻이다. 아니면 찾은 값이 전부가 아닐 수 있다.
 */
export async function pressAndRead(
  ctx: RunContext,
  computer: ComputerRef,
  page: { url: string; origin: string },
  options: {
    actions: BrowserActStep[];
    find: (page: KeyPage) => string[];
    /** 단추를 누른 뒤 읽은, 같은 사이트의 화면마다 부른다. 떠난 뒤의 화면은 주지 않는다. */
    onPage?: (page: KeyPage) => void;
    /** 이만큼 읽었으면 그만 봐도 되는지. 적어도 `atLeastMs`는 본다. */
    enough?: (found: ReadonlySet<string>) => boolean;
    atLeastMs: number;
    timeoutMs: number;
  },
): Promise<{ pressed: boolean; complete: boolean; found: ReadonlySet<string> }> {
  const { browser } = ctx.providers;
  const { signal } = ctx.context;
  const { find, onPage, enough = () => true, actions, atLeastMs, timeoutMs } = options;
  const found = new Set<string>();
  let pressed = true;
  let complete = false;
  // 누르기 전에 잠가, 누른 직후 서버가 멈춰도 다음 실행이 키를 보지 못한다.
  await setKeyPage(ctx, pageKey(page.url));
  let settledAt = Date.now();
  let stalled = false;
  try {
    const result = await browser.act(computer, { actions, signal }, ctx.context);
    // 앞의 동의 칸만 눌리고 마지막 단추는 안 눌렸을 수 있다.
    pressed = result.ok || result.uncertain !== false || result.completed >= actions.length;
    let now: BrowserActResult | BrowserSnapshotResult = result;
    const started = Date.now();
    let fresh = true;
    let lastReadOk = false;
    const look = async () => {
      if (!fresh) now = await browser.snapshot(computer, { signal }, ctx.context);
      fresh = false;
      // 도우미는 못 읽은 화면을 예외가 아니라 오류가 담긴 결과로 돌려주기도 한다.
      lastReadOk = !now.error && !now.fallback && !now.loading;
      if (lastReadOk) {
        stalled ||= Date.now() - settledAt >= LOADING_GIVES_UP_MS;
        settledAt = Date.now();
      }
      // 다른 사이트로 옮겨 갔으면 거기 보이는 값은 이 사이트의 키가 아니다.
      if (URL.parse(now.url)?.origin === page.origin) {
        onPage?.(now);
        for (const key of find(now)) found.add(key);
      }
      return lastReadOk && enough(found) && Date.now() - started >= atLeastMs;
    };
    if (pressed)
      await pollUntil(look, {
        intervalMs: READ_EVERY_MS,
        timeoutMs,
        signal,
        onTimeout: () => undefined,
      });
    complete = lastReadOk && !stalled;
  } catch {
    // 오류에는 화면 글자가 담길 수 있어 기록하지도 넘기지도 않는다.
  } finally {
    for (const key of found) addRunSecrets(ctx, passwordRedactionForms(key));
    if (pressed) await leaveKeyPage(ctx, computer, page.origin, found, find);
    else await setKeyPage(ctx, null);
  }
  return { pressed, complete, found };
}
