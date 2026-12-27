import type { BrowserNavigateResult } from "@rakazo/adapter-kit";
import type { RunContext } from "../../runs/assembly/run-context.js";

export const KEY_ON_SCREEN =
  "A new key may still be on the screen, so it can't be read. Open a different page with browser_navigate first, without # in its address.";

/** 같은 문서인지 가리는 주소. 값이 담길 수 있는 물음표 뒤는 남기지 않는다. */
export function pageKey(url: string): string {
  const page = URL.parse(url);
  return page ? page.origin + page.pathname : "";
}

/** 컴퓨터 기록에서 이 봇의 화면에 걸린 잠금. 팀 컴퓨터에서도 봇마다 화면이 따로다. */
export function keyPageOf(newKeyPages: unknown, botId: string): string | null {
  const page = (newKeyPages as Record<string, unknown> | null | undefined)?.[botId];
  return typeof page === "string" ? page : null;
}

/**
 * 키가 보일 수 있는 화면을 컴퓨터 기록에 남긴다. 다음 실행도, 갑자기 멈춘 뒤의 실행도 보지 못한다.
 * `null`이면 푼다. 한 번에 고쳐 다른 봇의 잠금을 지우지 않는다.
 */
export async function setKeyPage(ctx: RunContext, page: string | null): Promise<void> {
  if (page) ctx.state.screen.keyPage = page;
  const { prisma } = ctx.deps;
  const { id } = ctx.computer.stored;
  const changed = page
    ? await prisma.$executeRaw`UPDATE computers SET "newKeyPages" = COALESCE("newKeyPages", '{}'::jsonb) || jsonb_build_object(${ctx.bot.id}::text, ${page}::text) WHERE id = ${id}`
    : await prisma.$executeRaw`UPDATE computers SET "newKeyPages" = "newKeyPages" - ${ctx.bot.id}::text WHERE id = ${id}`;
  if (!changed) throw new Error("The computer was not found");
  ctx.state.screen.keyPage = page;
}

/** 잠긴 동안의 이동. 정말 다른 문서로 바뀌었을 때만 풀고, 그 전에는 화면 내용을 넘기지 않는다. */
export async function navigateAwayFromKey(
  ctx: RunContext,
  url: string,
  navigate: (saveDownloads: boolean) => Promise<BrowserNavigateResult>,
): Promise<BrowserNavigateResult> {
  const locked = ctx.state.screen.keyPage;
  if (!locked) return navigate(true);
  const refused = { url: locked, title: "", error: KEY_ON_SCREEN };
  // `#`만 바뀌면 브라우저가 문서를 새로 열지 않는다.
  if (url.includes("#") || pageKey(url) === locked) return refused;
  // 내려받기를 맡기지 않으면 도우미는 새 문서가 열렸을 때만 성공한다. 맡기면 옛 화면을 돌려줄 수 있다.
  const page = await navigate(false);
  if (page.error || page.fallback || !page.url || pageKey(page.url) === locked) return refused;
  await setKeyPage(ctx, null);
  return page;
}
