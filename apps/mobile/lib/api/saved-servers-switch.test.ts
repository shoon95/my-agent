vi.mock("../settings/ai-consent", () => ({ promptAiConsent: vi.fn() }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

import { deferred, flush } from "@rakazo/core/test-async";
import * as SecureStore from "expo-secure-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deleteAccount, signOut } from "../auth/api-auth.js";
import { currentApiBase, noteServerReachable } from "./api.js";
import {
  forgetSavedServer,
  loadApiBase,
  resetApiBase,
  saveApiBase,
  selectSpace,
  switchAccount,
} from "./api-server.js";
import { defaultApiBase } from "./endpoint.js";
import { loadSavedServers, savedServers } from "./saved-servers.js";
import {
  loadParkedAccounts,
  loadServerSession,
  noteSessionAccount,
  parkedAccounts,
} from "./server-sessions.js";
import { currentSessionGeneration, loadSessionToken, restoreSessionToken } from "./session.js";

vi.mock("../notifications/live-notifications.js", () => ({
  resumeLiveNotifications: vi.fn(async () => undefined),
  stopLiveNotifications: vi.fn(async () => undefined),
}));
vi.mock("./network-cache.js", () => ({ clearNetworkCache: vi.fn() }));

const ONE = "https://one.example.test";
const TWO = "https://two.example.test";
const ACCESS = { "CF-Access-Client-Id": "id.access", "CF-Access-Client-Secret": "secret" };
const SAVED_KEY = "rakazo.saved_servers";

let store: Map<string, string>;

function listed() {
  return savedServers().map((entry) => entry.apiBase);
}

beforeEach(async () => {
  store = new Map();
  vi.mocked(SecureStore.getItemAsync).mockImplementation(async (key) => store.get(key) ?? null);
  vi.mocked(SecureStore.setItemAsync).mockImplementation(async (key, value) => {
    store.set(key, value);
  });
  vi.mocked(SecureStore.deleteItemAsync).mockImplementation(async (key) => {
    store.delete(key);
  });
  await resetApiBase();
  store.clear();
  await loadSavedServers();
  await loadParkedAccounts();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("saved servers across a server switch", () => {
  it("remembers the server it moved to and the default server it left is not listed", async () => {
    await expect(saveApiBase(ONE, ACCESS)).resolves.toEqual({ ok: true, url: ONE });
    expect(savedServers()).toEqual([{ apiBase: ONE, headers: ACCESS }]);
  });

  it("lists the server it left, with its headers, so it can be returned to", async () => {
    await saveApiBase(ONE, ACCESS);
    await saveApiBase(TWO, {});
    expect(savedServers()).toEqual([
      { apiBase: TWO, headers: {} },
      { apiBase: ONE, headers: ACCESS },
    ]);
    await resetApiBase();
    expect(listed()).toEqual([TWO, ONE]);
  });

  it("keeps a server set up before the list existed when it is left for the default", async () => {
    store.set("rakazo.api_base", ONE);
    store.set("rakazo.server_headers", JSON.stringify({ apiBase: ONE, headers: ACCESS }));
    await loadApiBase();
    expect(currentApiBase()).toBe(ONE);
    expect(savedServers()).toEqual([]);
    await resetApiBase();
    expect(savedServers()).toEqual([{ apiBase: ONE, headers: ACCESS }]);
  });

  it("saving the same server again updates its headers without a duplicate", async () => {
    await saveApiBase(ONE, {});
    await saveApiBase(ONE, ACCESS);
    expect(savedServers()).toEqual([{ apiBase: ONE, headers: ACCESS }]);
  });

  it("lists nothing for the default server, with or without headers", async () => {
    await saveApiBase(defaultApiBase(), {});
    expect(savedServers()).toEqual([]);
    await saveApiBase(defaultApiBase(), ACCESS);
    expect(savedServers()).toEqual([]);
    expect(store.has(SAVED_KEY)).toBe(false);
  });

  it("lists nothing when the switch fails", async () => {
    vi.mocked(SecureStore.setItemAsync).mockImplementation(async (key, value) => {
      if (key === "rakazo.api_base") throw new Error("device locked");
      store.set(key, value);
    });
    await expect(saveApiBase(ONE, ACCESS)).resolves.toEqual({
      ok: false,
      error: "Could not save the server URL",
    });
    expect(currentApiBase()).toBe(defaultApiBase());
    expect(savedServers()).toEqual([]);
    expect(store.has(SAVED_KEY)).toBe(false);
  });

  it("does not fail a committed switch when the list cannot be written", async () => {
    vi.mocked(SecureStore.setItemAsync).mockImplementation(async (key, value) => {
      if (key === SAVED_KEY) throw new Error("device locked");
      store.set(key, value);
    });
    await expect(saveApiBase(ONE, ACCESS)).resolves.toEqual({ ok: true, url: ONE });
    expect(currentApiBase()).toBe(ONE);
    expect(savedServers()).toEqual([]);
    await expect(resetApiBase()).resolves.toEqual({ ok: true, url: defaultApiBase() });
    expect(currentApiBase()).toBe(defaultApiBase());
  });

  it("loads the list at launch next to the server it belongs to", async () => {
    await saveApiBase(ONE, ACCESS);
    await saveApiBase(TWO, {});
    await loadSavedServers();
    store.set("rakazo.api_base", TWO);
    await loadApiBase();
    expect(listed()).toEqual([TWO, ONE]);
  });

  it("leaving a server whose headers did not load keeps the headers it was saved with", async () => {
    await saveApiBase(ONE, ACCESS);
    // The headers value is damaged at launch, so the app holds none for the server it is on.
    store.set("rakazo.server_headers", "damaged");
    await loadApiBase();
    expect(currentApiBase()).toBe(ONE);
    await resetApiBase();
    expect(savedServers()).toEqual([{ apiBase: ONE, headers: ACCESS }]);
  });

  it("removing a server signs out of the session kept for it, with its headers", async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    await saveApiBase(ONE, ACCESS);
    await restoreSessionToken("one-token");
    await resetApiBase();
    fetchMock.mockClear();

    await expect(forgetSavedServer(ONE)).resolves.toBe(true);

    expect(listed()).toEqual([]);
    await expect(loadServerSession(ONE)).resolves.toEqual({ ok: true, value: null });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${ONE}/api/auth/sign-out`);
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer one-token");
    expect(new Headers(init.headers).get("CF-Access-Client-Id")).toBe("id.access");
  });

  it("signs out of a kept session once its server falls off the list", async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    await saveApiBase(ONE, ACCESS);
    await restoreSessionToken("one-token");
    for (const index of [2, 3, 4, 5, 6]) await saveApiBase(`https://s${index}.example.test`, {});
    expect(listed()).not.toContain(ONE);

    await expect(loadServerSession(ONE)).resolves.toEqual({ ok: true, value: null });
    await vi.waitFor(() =>
      expect(fetchMock.mock.calls.map(([url]) => url)).toContain(`${ONE}/api/auth/sign-out`),
    );
  });
});

describe("signed-in accounts", () => {
  const signOutCalls = () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    return () =>
      fetchMock.mock.calls
        .filter(([url]) => String(url).endsWith("/api/auth/sign-out"))
        .map(([url, init]) => [
          String(url),
          new Headers((init as RequestInit).headers).get("authorization"),
        ]);
  };

  async function signInAs(token: string, userId: string) {
    await restoreSessionToken(token);
    noteSessionAccount(currentSessionGeneration(), currentApiBase(), {
      userId,
      email: `${userId}@example.com`,
    });
  }

  const here = () => ({ apiBase: currentApiBase(), headers: {} });
  const accounts = () => parkedAccounts().map((entry) => [entry.apiBase, entry.userId]);

  it("adding an account parks the one in use and signs in to none on the same server", async () => {
    signOutCalls();
    await signInAs("a-token", "a");
    await expect(switchAccount(here(), null)).resolves.toEqual({
      ok: true,
      url: defaultApiBase(),
    });
    expect(await loadSessionToken()).toBe("");
    expect(currentApiBase()).toBe(defaultApiBase());
    expect(accounts()).toEqual([[defaultApiBase(), "a"]]);

    // Sign-in offers the way back until another account signs in.
    await switchAccount(here(), "a");
    expect(await loadSessionToken()).toBe("a-token");
    expect(accounts()).toEqual([]);
  });

  it("adds no account while the session in use has not reported its account", async () => {
    signOutCalls();
    await restoreSessionToken("unknown-token");
    expect(await switchAccount(here(), null)).toMatchObject({ ok: false });
    expect(await loadSessionToken()).toBe("unknown-token");
    expect(accounts()).toEqual([]);
  });

  it("leaves no Space of the account parked to restore at the next launch", async () => {
    signOutCalls();
    await signInAs("a-token", "a");
    await selectSpace("space-a");

    await switchAccount(here(), null);

    expect(store.has("rakazo.space_rollback")).toBe(false);
  });

  it("switches between two accounts on one server, parking the one left", async () => {
    const calls = signOutCalls();
    await signInAs("a-token", "a");
    await switchAccount(here(), null);
    await signInAs("b-token", "b");

    await switchAccount(here(), "a");

    expect(await loadSessionToken()).toBe("a-token");
    expect(accounts()).toEqual([[defaultApiBase(), "b"]]);
    await expect(loadServerSession(defaultApiBase(), "b")).resolves.toMatchObject({
      ok: true,
      value: { token: "b-token" },
    });
    expect(calls()).toEqual([]);
  });

  it("switches to an account on another server and back to the one last used here", async () => {
    signOutCalls();
    await signInAs("a-token", "a");
    await saveApiBase(ONE, ACCESS);
    await signInAs("one-token", "c");

    await switchAccount({ apiBase: defaultApiBase(), headers: {} }, "a");
    expect(currentApiBase()).toBe(defaultApiBase());
    expect(await loadSessionToken()).toBe("a-token");

    await saveApiBase(ONE, ACCESS);
    expect(await loadSessionToken()).toBe("one-token");
    expect(accounts()).toEqual([[defaultApiBase(), "a"]]);
  });

  it("keeps a parked account parked when its server is entered with another session in use", async () => {
    signOutCalls();
    await signInAs("a-token", "a");
    await switchAccount(here(), null);
    await signInAs("b-token", "b");

    await loadApiBase();

    expect(await loadSessionToken()).toBe("b-token");
    expect(accounts()).toEqual([[defaultApiBase(), "a"]]);
  });

  it("opens no parked account at the launch after signing out", async () => {
    signOutCalls();
    await signInAs("a-token", "a");
    await switchAccount(here(), null);
    await signInAs("b-token", "b");
    await signOut();

    await loadApiBase();

    expect(await loadSessionToken()).toBe("");
    expect(accounts()).toEqual([[defaultApiBase(), "a"]]);
  });

  it("deleting an account forgets a copy kept from an earlier sign-in to it", async () => {
    signOutCalls();
    await signInAs("a-token", "a");
    await switchAccount(here(), null);
    await signInAs("a-again-token", "a");

    await deleteAccount("password");

    expect(accounts()).toEqual([]);
    await expect(loadServerSession(defaultApiBase(), "a")).resolves.toEqual({
      ok: true,
      value: null,
    });
  });

  it("signing out of all accounts revokes every parked session", async () => {
    const calls = signOutCalls();
    await signInAs("a-token", "a");
    await saveApiBase(ONE, ACCESS);
    await signInAs("one-token", "c");
    await switchAccount(here(), null);
    await signInAs("b-token", "b");

    await signOut({ allAccounts: true });

    expect(accounts()).toEqual([]);
    await vi.waitFor(() =>
      expect(calls().sort()).toEqual(
        [
          [`${ONE}/api/auth/sign-out`, "Bearer b-token"],
          [`${ONE}/api/auth/sign-out`, "Bearer one-token"],
          [`${defaultApiBase()}/api/auth/sign-out`, "Bearer a-token"],
        ].sort(),
      ),
    );
  });

  it("signing out signs out an earlier session of the same account kept on the device", async () => {
    const calls = signOutCalls();
    await signInAs("a-token", "a");
    await switchAccount(here(), null);
    await signInAs("a-again-token", "a");

    await signOut();

    expect(accounts()).toEqual([]);
    await vi.waitFor(() =>
      expect(
        calls()
          .map(([, auth]) => auth)
          .sort(),
      ).toEqual(["Bearer a-again-token", "Bearer a-token"]),
    );
  });

  it("keeps an account parked, with its server's headers, once its server falls off the list", async () => {
    const calls = signOutCalls();
    await saveApiBase(ONE, ACCESS);
    await signInAs("c-token", "c");
    for (const index of [2, 3, 4, 5, 6]) await saveApiBase(`https://s${index}.example.test`, {});
    expect(listed()).not.toContain(ONE);

    expect(parkedAccounts()).toMatchObject([{ apiBase: ONE, userId: "c", headers: ACCESS }]);
    await expect(loadServerSession(ONE, "c")).resolves.toMatchObject({
      ok: true,
      value: { token: "c-token" },
    });
    expect(calls()).toEqual([]);
  });

  it("removing a server signs out of every account parked on it", async () => {
    const calls = signOutCalls();
    await saveApiBase(ONE, ACCESS);
    await signInAs("c-token", "c");
    await switchAccount(here(), null);
    await signInAs("d-token", "d");
    await resetApiBase();

    await expect(forgetSavedServer(ONE)).resolves.toBe(true);

    expect(accounts()).toEqual([]);
    await vi.waitFor(() =>
      expect(
        calls()
          .map(([, auth]) => auth)
          .sort(),
      ).toEqual(["Bearer c-token", "Bearer d-token"]),
    );
  });
});

describe("ending push on the server switched away from", () => {
  const PENDING_KEY = "rakazo.ending_push";
  // Back twice in a row, as a flapping connection is.
  const reconnect = async () => [false, true, false, true].forEach(noteServerReachable);
  const later = (hours: number) => vi.setSystemTime(Date.now() + hours * 3_600_000);

  /** Answers each end of push with the next status, then with 200. */
  function endPushCalls(...answers: (number | Promise<number>)[]) {
    const sent: { url: string; headers: Headers; saved?: string }[] = [];
    const answer = async (url: string, init?: RequestInit) => {
      if (!url.endsWith("/rpc/notifications/unregisterPush")) return new Response("{}");
      sent.push({ url, headers: new Headers(init?.headers), saved: store.get(PENDING_KEY) });
      return new Response("{}", { status: await (answers.shift() ?? 200) });
    };
    vi.stubGlobal("fetch", vi.fn(answer));
    return sent;
  }

  async function leaveOne(...answers: (number | Promise<number>)[]) {
    const sent = endPushCalls(...answers);
    await saveApiBase(ONE, ACCESS);
    await restoreSessionToken("one-token");
    noteSessionAccount(currentSessionGeneration(), ONE, { userId: "c", email: "c@example.test" });
    await saveApiBase(TWO, {});
    await flush();
    noteServerReachable(false);
    await flush();
    expect(sent).toHaveLength(1);
    return sent;
  }

  it.each([
    ["the connection returns", reconnect],
    ["the app opens", loadApiBase],
  ])("tries again when %s, less and less often", async (_when, open) => {
    const sent = await leaveOne(503, 503, 503);
    const tries: number[] = [];
    for (const hours of [0, 0, 0.25, 0.5, 0.5, 100]) {
      later(hours);
      await open();
      await flush();
      tries.push(sent.length);
    }
    expect(tries).toEqual([2, 2, 3, 3, 4, 4]);
    for (const { url, headers, saved } of sent) {
      expect(url).toBe(`${ONE}/rpc/notifications/unregisterPush`);
      expect(headers.get("authorization")).toBe("Bearer one-token");
      expect(headers.get("cf-access-client-id")).toBe("id.access");
      // Saved before the answer, so stopping the app does not lose it, and without the session.
      expect(saved).toContain(ONE);
      expect(saved).not.toMatch(/one-token|secret/);
    }
    expect(store.has(PENDING_KEY)).toBe(false);
  });

  it("sends and counts a slow first try once, however often the connection returns", async () => {
    const slow = deferred<number>();
    const sent = await leaveOne(slow.promise, 503);
    await reconnect();
    await flush();
    expect(sent).toHaveLength(1);
    slow.resolve(503);
    await flush();
    expect(JSON.parse(store.get(PENDING_KEY)!)).toMatchObject([{ apiBase: ONE, tries: 1 }]);
    await reconnect();
    await flush();
    expect(sent).toHaveLength(2);
  });

  it.each([200, 503])(
    "does not try again from what it read before the first try ended (%s)",
    async (status) => {
      const first = deferred<number>();
      const sent = await leaveOne(first.promise, 503);
      // The retry has read the entry and waits for the session kept for it.
      const session = deferred<void>();
      const read = vi.mocked(SecureStore.getItemAsync).getMockImplementation()!;
      let waits = 0;
      vi.mocked(SecureStore.getItemAsync).mockImplementation(async (key, options) => {
        const value = await read(key, options);
        if (value?.includes("one-token")) {
          waits += 1;
          await session.promise;
        }
        return value;
      });
      await reconnect();
      await flush();
      expect(waits).toBeGreaterThan(0);
      first.resolve(status);
      await flush();
      const saved = store.get(PENDING_KEY);
      session.resolve();
      await flush();
      expect(sent).toHaveLength(1);
      expect(store.get(PENDING_KEY)).toBe(saved);
      expect(store.has(PENDING_KEY)).toBe(status !== 200);
    },
  );

  it("gives up after twenty tries", async () => {
    const sent = await leaveOne(...Array.from({ length: 40 }, () => 503));
    for (let opened = 0; opened < 30; opened += 1) {
      later(100);
      await loadApiBase();
      await flush();
    }
    expect(sent).toHaveLength(20);
    expect(store.has(PENDING_KEY)).toBe(false);
  });

  it("does not end push for a session in use again or signed out", async () => {
    for (const leave of [
      () => saveApiBase(ONE, ACCESS),
      () => forgetSavedServer(ONE),
      async () => {
        // The session comes back only in memory, so its kept copy stays.
        vi.mocked(SecureStore.setItemAsync).mockImplementation(async (key, value) => {
          if (key === "rakazo.session_token") throw new Error("device locked");
          store.set(key, value);
        });
        await saveApiBase(ONE, ACCESS);
        await expect(loadServerSession(ONE, "c")).resolves.toMatchObject({
          value: { token: "one-token" },
        });
      },
    ]) {
      const sent = await leaveOne(503);
      await leave();
      await reconnect();
      await flush();
      expect(sent).toHaveLength(1);
      expect(store.has(PENDING_KEY)).toBe(false);
    }
  });

  it("switching back waits for a retry on its way, so it cannot undo the new registration", async () => {
    const slow = deferred<number>();
    const sent = await leaveOne(503, slow.promise);
    await reconnect();
    await flush();
    expect(sent).toHaveLength(2);
    const back = saveApiBase(ONE, ACCESS);
    await flush();
    expect(await loadSessionToken()).toBe("");
    slow.resolve(200);
    await back;
    expect(await loadSessionToken()).toBe("one-token");
  });

  it.each(["the session kept for it", "what is left to end"])(
    "does not end push for a session that came back into use while a retry read %s",
    async (reading) => {
      const sent = await leaveOne(503);
      const session = [...store.keys()].find((key) => key.startsWith("rakazo.server_session."));
      // The retry reads what is left twice: to begin, and again right before it sends.
      const [slow, nth] = reading === "what is left to end" ? [PENDING_KEY, 2] : [session, 1];
      let reads = 0;
      vi.mocked(SecureStore.getItemAsync).mockImplementation(async (key) => {
        const value = store.get(key) ?? null;
        if (key === slow && ++reads === nth) await saveApiBase(ONE, ACCESS);
        return value;
      });
      await reconnect();
      await flush();
      expect(reads).toBeGreaterThanOrEqual(nth);
      expect(await loadSessionToken()).toBe("one-token");
      expect(sent).toHaveLength(1);
    },
  );
});
