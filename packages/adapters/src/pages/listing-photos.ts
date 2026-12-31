import type { PageBrowserResult } from "@rakazo/adapter-kit";
import type { ProductItem } from "@rakazo/contracts";
import { extractLinksFromText, productPhotoUrl, resolveActionApprovalDetail } from "@rakazo/core";
import { normalizedHttpUrl, urlSite } from "@rakazo/core/egress";
import { getLogger } from "@rakazo/logging";
import { pagePhotoUrl } from "../routines/routine-restock-page.js";
import type { RunContext } from "../runs/assembly/run-context.js";
import { conversationGroupId } from "../runs/assembly/run-context.js";
import { PASSED_EFFECT_STATUSES } from "../runs/lifecycle/run-effects.js";
import type { ToolCall } from "../runs/tools/run-tool-gate.js";
import { addressGiven } from "../runs/tools/run-tools-page-images.js";
import { storeProductPhoto } from "../storage/thread-artifacts.js";
import { fetchSafeWebText } from "../web/web-ssrf.js";
import { encodePageImage, fetchPageImage } from "./page-image.js";

/** The network and storage the photos go through; a test passes its own. */
const live = () => ({
  readPage: fetchSafeWebText,
  readPhoto: fetchPageImage,
  encode: encodePageImage,
  store: storeProductPhoto,
});

const PAGE_TIMEOUT_MS = 10_000;
const PAGE_MAX_BYTES = 3 * 1024 * 1024;

/** web_fetch로 읽은 페이지가 자기 사이트로 적어 둔 링크. 다른 사이트로 가는 링크는 뺀다. */
export function ownSiteLinks(result: unknown): string[] {
  const page = result as { url?: unknown; text?: unknown } | null;
  if (typeof page?.url !== "string" || typeof page.text !== "string") return [];
  const site = urlSite(page.url);
  if (!site) return [];
  return extractLinksFromText(page.text).flatMap((link) => {
    const url = normalizedHttpUrl(link);
    return url && urlSite(url) === site ? [url] : [];
  });
}

/**
 * 이 실행이 이미 연 페이지로 알게 된 매물 주소. 브라우저로 연 주소와, web_fetch로 읽은 페이지가 자기 사이트의
 * 매물로 적어 둔 링크다. 검색 목록만 읽고 카드를 만들어도 사진을 받을 수 있다. 주소를 그 사이트가 직접 썼으므로 봇이
 * 대화 내용을 섞을 수 없고, 다른 사이트로 가는 링크는 넣지 않는다.
 */
async function seenListings(ctx: RunContext): Promise<ReadonlySet<string>> {
  const effects = await ctx.deps.prisma.externalEffect.findMany({
    where: {
      runId: ctx.runId,
      kind: { in: ["web_fetch", "browser_navigate"] },
      status: { in: PASSED_EFFECT_STATUSES },
    },
    select: { kind: true, result: true },
  });
  const seen = new Set(ctx.state.listedUrls);
  for (const { kind, result } of effects) {
    if (kind === "browser_navigate") {
      // 이동이 거절되거나 확실하지 않으면 브라우저가 그 주소를 열었다고 볼 수 없다.
      const page = result as Partial<PageBrowserResult> | null;
      if (!page?.url || page.ok === false || page.uncertain || page.error) continue;
      const opened = normalizedHttpUrl(page.url);
      if (opened) seen.add(opened);
      continue;
    }
    for (const url of ownSiteLinks(result)) seen.add(url);
  }
  return seen;
}

/**
 * The photo a listing's page names for itself. The bot writes the item's own photo addresses, and
 * a page that misled it could have it put private text in one, so those are never fetched here.
 */
async function listingPhoto(
  ctx: RunContext,
  href: string,
  io: ReturnType<typeof live>,
  seen: () => Promise<ReadonlySet<string>>,
): Promise<{ bytes: Uint8Array; url: string } | undefined> {
  const url = normalizedHttpUrl(href);
  const site = url ? urlSite(url) : undefined;
  if (!url || !site) return undefined;
  const { signal } = ctx.context;
  // The page and its photo may sit on, or redirect to, a site the user blocked or wants asked about.
  const rules = await ctx.trust.loadApprovalRules();
  const siteAllowed = (next: URL) => {
    const site = urlSite(next.href);
    return (
      Boolean(site) &&
      resolveActionApprovalDetail({ toolName: "web_fetch", site, rules }).decision === "allow"
    );
  };
  if (!siteAllowed(new URL(url))) return undefined;
  if (!(await addressGiven(ctx, url, site)) && !(await seen()).has(url)) return undefined;
  const page = await io.readPage(url, {
    signal,
    timeoutMs: PAGE_TIMEOUT_MS,
    maxBytes: PAGE_MAX_BYTES,
    truncate: true,
    allowedPorts: [80, 443],
    headers: { accept: "text/html" },
    allowRedirect: siteAllowed,
  });
  const photo = pagePhotoUrl(page.body, page.url);
  if (!photo || !productPhotoUrl(photo) || !siteAllowed(new URL(photo))) return undefined;
  const bytes = await io.readPhoto(photo, { signal, allowRedirect: siteAllowed });
  if (typeof bytes === "string") return undefined;
  const image = await io.encode(bytes);
  return typeof image === "string" ? undefined : { bytes: image.bytes, url: photo };
}

/** The items with each photo the server could keep. One it could not leaves its item as given. */
export function withListingPhotos(
  ctx: RunContext,
  call: ToolCall,
  items: readonly ProductItem[],
  io = live(),
): Promise<ProductItem[]> {
  const { deps, run, bot } = ctx;
  const { artifacts } = deps;
  let loading: Promise<ReadonlySet<string>> | undefined;
  const seen = () => (loading ??= seenListings(ctx));
  return Promise.all(
    items.map(async (item, index) => {
      if (!artifacts || !item.href) return item;
      if (!ctx.tools.offered.some((tool) => tool.name === "web_fetch")) return item;
      try {
        const photo = await listingPhoto(ctx, item.href, io, seen);
        if (!photo) return item;
        const photoId = await io.store(
          { prisma: deps.prisma, artifacts },
          {
            spaceId: run.spaceId,
            userId: run.userId,
            botId: bot.id,
            groupId: conversationGroupId(ctx) ?? undefined,
            runId: run.id,
            operationId: `${call.effectKey}:photo-${index}`,
            bytes: photo.bytes,
          },
        );
        return { ...item, photoId, photoOf: item.images.find((image) => image === photo.url) };
      } catch (error) {
        ctx.context.signal.throwIfAborted();
        // The address names what the user is shopping for, so only the kind of failure is logged.
        getLogger().warn("product_photo.unavailable", { "error.name": (error as Error).name });
        return item;
      }
    }),
  );
}
