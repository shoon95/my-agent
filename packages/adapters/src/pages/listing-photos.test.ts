import { beforeEach, expect, it, vi } from "vitest";
import type { RunContext } from "../runs/assembly/run-context.js";
import type { ToolCall } from "../runs/tools/run-tool-gate.js";
import { integrationTools } from "../runs/tools/run-tools-integrations.js";
import { withListingPhotos } from "./listing-photos.js";

const readPage = vi.fn();
const readPhoto = vi.fn();
const store = vi.fn();
const encode = vi.fn();

const listing = "https://market.example.com/p/1";
const jacket = {
  title: "Jacket",
  href: listing,
  images: ["https://evil.example.net/x.png?mail=secret-plan"],
};
const page = (image: string, about = listing) => ({
  url: listing,
  body: `<html><head><meta property="og:url" content="${about}"><meta property="og:image" content="${image}"></head></html>`,
});

type Effect = { kind: string; request: { url: string }; result: unknown };

function show(
  options: {
    opened?: boolean;
    tools?: string[];
    blocked?: string;
    effects?: Effect[];
    listed?: string[];
  } = {},
) {
  const { opened = true, tools = ["web_fetch"], effects = [] } = options;
  const ctx = {
    run: { id: "run-1", spaceId: "space-1", userId: "user-1" },
    bot: { id: "bot-1" },
    thread: { groupId: null },
    source: {},
    runId: "run-1",
    context: { signal: new AbortController().signal },
    tools: { offered: tools.map((name) => ({ name })) },
    trust: {
      searchResultUrls: new Set<string>(),
      listedUrls: new Set(options.listed),
      loadSharedUrls: async () => [],
      loadTrustedSites: async () => new Set<string>(),
      loadApprovalRules: async () =>
        options.blocked ? [{ effect: "deny", matchKind: "site", matchValue: options.blocked }] : [],
    },
    deps: {
      artifacts: {},
      prisma: {
        externalEffect: {
          findFirst: async () => (opened ? { id: "effect-1" } : null),
          findMany: async () => effects,
        },
      },
    },
  } as unknown as RunContext;
  return withListingPhotos(ctx, { effectKey: "call-1" } as ToolCall, [jacket], {
    readPage,
    readPhoto,
    store,
    encode,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  encode.mockImplementation(async (bytes: Uint8Array) => ({ bytes }));
  readPage.mockResolvedValue(page("/photos/1.jpg?w=600&amp;q=80"));
  readPhoto.mockResolvedValue(new Uint8Array([1]));
  store.mockResolvedValue("photo-1");
});

it("keeps the photo the listing's page names, never the address the bot wrote", async () => {
  expect(await show()).toEqual([{ ...jacket, photoId: "photo-1" }]);
  expect(readPhoto).toHaveBeenCalledExactlyOnceWith(
    "https://market.example.com/photos/1.jpg?w=600&q=80",
    expect.anything(),
  );
});

it("contacts no site for a listing this run was not given, or without web_fetch", async () => {
  expect(await show({ opened: false })).toEqual([jacket]);
  expect(await show({ tools: [] })).toEqual([jacket]);
  expect(readPage).not.toHaveBeenCalled();
});

it("keeps the photo of a listing the run saw in a site's own list or opened in the browser", async () => {
  const list = (url: string, link = listing): Effect => ({
    kind: "web_fetch",
    request: { url },
    result: { url, title: "Search", text: `Jacket (${link})\n700,000` },
  });
  const search = "https://www.market.example.com/search?q=jacket";
  const kept = [{ ...jacket, photoId: "photo-1" }];
  expect(await show({ opened: false, effects: [list(search)] })).toEqual(kept);
  // 묻지 않고 읽은 목록은 실행 기록 없이 이 실행의 기억에만 있다.
  const listedUrls = new Set<string>();
  const reading = {
    context: {},
    computer: {},
    providers: { web: { fetch: async () => list(search).result } },
    trust: { listedUrls },
  } as unknown as RunContext;
  const call = { args: { url: search }, finish: async (page: unknown) => page };
  await integrationTools.web_fetch!(reading, call as unknown as ToolCall);
  expect(await show({ opened: false, listed: [...listedUrls] })).toEqual(kept);
  const browsed: Effect = {
    kind: "browser_navigate",
    request: { url: listing },
    result: { url: listing, title: "Jacket" },
  };
  expect(await show({ opened: false, effects: [browsed] })).toEqual(kept);

  readPage.mockClear();
  // 다른 사이트가 적은 링크, 목록에 없는 주소, 차단한 사이트는 열지 않는다.
  for (const effects of [
    [list("https://evil.test/list")],
    [list(search, `${listing}23`)],
    [{ ...list(search), result: { error: "timed out" } }],
    [{ ...browsed, result: null }],
    [{ ...browsed, result: { error: "Someone is using the computer" } }],
    [{ ...browsed, result: { ok: false, url: listing } }],
    [{ ...browsed, result: { uncertain: true, url: listing } }],
  ])
    expect(await show({ opened: false, effects })).toEqual([jacket]);
  expect(await show({ opened: false, effects: [list(search)], blocked: "example.com" })).toEqual([
    jacket,
  ]);
  expect(readPage).not.toHaveBeenCalled();
});

it("shows the card as given when the page or its photo cannot be used", async () => {
  readPage.mockRejectedValueOnce(new Error("timed out"));
  expect(await show()).toEqual([jacket]);
  readPage.mockResolvedValueOnce(page("http://localhost/x.png"));
  expect(await show()).toEqual([jacket]);
  readPhoto.mockResolvedValueOnce("too large");
  expect(await show()).toEqual([jacket]);
  expect(store).not.toHaveBeenCalled();
});

it("takes no photo from a page whose tags describe the whole site, not the listing", async () => {
  for (const front of ["http://market.example.com", "https://market.example.com/", "/"]) {
    readPage.mockResolvedValueOnce(page("/site-logo.webp", front));
    expect(await show()).toEqual([jacket]);
  }
  expect(readPhoto).not.toHaveBeenCalled();
  readPage.mockResolvedValueOnce(page("/1.jpg", "https://market.example.com/?item=1"));
  expect(await show()).toEqual([{ ...jacket, photoId: "photo-1" }]);
});

it("goes to no site the user blocked, for the photo or by a redirect", async () => {
  const blocked = "blocked.test";
  readPage.mockResolvedValueOnce(page(`https://cdn.${blocked}/1.jpg`));
  expect(await show({ blocked })).toEqual([jacket]);
  expect(readPhoto).not.toHaveBeenCalled();
  await show({ blocked });
  for (const read of [readPage, readPhoto]) {
    const { allowRedirect } = read.mock.lastCall![1];
    expect(allowRedirect(new URL(`https://cdn.${blocked}/1.jpg`))).toBe(false);
    expect(allowRedirect(new URL("https://cdn.example.com/1.jpg"))).toBe(true);
  }
});

it("says which of the bot's photos the kept one is a copy of", async () => {
  readPage.mockResolvedValueOnce(page(jacket.images[0]!));
  expect(await show()).toEqual([{ ...jacket, photoId: "photo-1", photoOf: jacket.images[0] }]);
});
