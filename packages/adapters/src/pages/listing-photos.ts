import type { ProductItem } from "@rakazo/contracts";
import { productPhotoUrl, resolveActionApprovalDetail } from "@rakazo/core";
import { normalizedHttpUrl, urlSite } from "@rakazo/core/egress";
import { getLogger } from "@rakazo/logging";
import { pagePhotoUrl } from "../routines/routine-restock-page.js";
import type { RunContext } from "../runs/assembly/run-context.js";
import { conversationGroupId } from "../runs/assembly/run-context.js";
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

/**
 * The photo a listing's page names for itself. The bot writes the item's own photo addresses, and
 * a page that misled it could have it put private text in one, so those are never fetched here.
 */
async function listingPhoto(
  ctx: RunContext,
  href: string,
  io: ReturnType<typeof live>,
): Promise<{ bytes: Uint8Array; url: string } | undefined> {
  const url = normalizedHttpUrl(href);
  const site = url ? urlSite(url) : undefined;
  if (!url || !site || !(await addressGiven(ctx, url, site))) return undefined;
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
  return Promise.all(
    items.map(async (item, index) => {
      if (!artifacts || !item.href) return item;
      if (!ctx.tools.offered.some((tool) => tool.name === "web_fetch")) return item;
      try {
        const photo = await listingPhoto(ctx, item.href, io);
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
