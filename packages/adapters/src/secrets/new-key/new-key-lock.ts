import type { BrowserNavigateResult } from "@rakazo/adapter-kit";
import type { RunContext } from "../../runs/assembly/run-context.js";

export const KEY_ON_SCREEN =
  "A new key may still be on the screen, so it can't be read. Open a different page with browser_navigate first, without # in its address.";

/** 같은 문서인지 가리는 주소. 값이 담길 수 있는 물음표 뒤는 남기지 않는다. */
export function pageKey(url: string): string {
  const page = URL.parse(url);
  return page ? page.origin + page.pathname : "";
}

/**
 * 키가 보일 수 있는 화면을 컴퓨터 기록에 남긴다. 다음 실행도, 갑자기 멈춘 뒤의 실행도 보지 못한다.
 * `null`이면 푼다.
 */
export async function setKeyPage(ctx: RunContext, page: string | null): Promise<void> {
  if (page) ctx.state.screen.keyPage = page;
  const { count } = await ctx.deps.prisma.computer.updateMany({
    where: { id: ctx.computer.stored.id },
    data: { newKeyPage: page },
  });
  if (!count) throw new Error("The computer was not found");
  ctx.state.screen.keyPage = page;
}

/** 잠긴 동안의 이동. 정말 다른 문서로 바뀌었을 때만 풀고, 그 전에는 화면 내용을 넘기지 않는다. */
export async function navigateAwayFromKey(
  ctx: RunContext,
  url: string,
  navigate: () => Promise<BrowserNavigateResult>,
): Promise<BrowserNavigateResult> {
  const locked = ctx.state.screen.keyPage;
  if (!locked) return navigate();
  const refused = { url: locked, title: "", error: KEY_ON_SCREEN };
  // `#`만 바뀌면 브라우저가 문서를 새로 열지 않는다.
  if (url.includes("#") || pageKey(url) === locked) return refused;
  const page = await navigate();
  if (page.error || page.fallback || !page.url || pageKey(page.url) === locked) return refused;
  await setKeyPage(ctx, null);
  return page;
}
