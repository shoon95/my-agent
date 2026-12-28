import { beforeEach, expect, it, vi } from "vitest";
import type { RunContext } from "../runs/assembly/run-context.js";
import type { ToolCall } from "../runs/tools/run-tool-gate.js";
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

function show(options: { opened?: boolean; tools?: string[]; blocked?: string } = {}) {
  const { opened = true, tools = ["web_fetch"] } = options;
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
      loadSharedUrls: async () => [],
      loadTrustedSites: async () => new Set<string>(),
      loadApprovalRules: async () =>
        options.blocked ? [{ effect: "deny", matchKind: "site", matchValue: options.blocked }] : [],
    },
    deps: {
      artifacts: {},
      prisma: { externalEffect: { findFirst: async () => (opened ? { id: "effect-1" } : null) } },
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
