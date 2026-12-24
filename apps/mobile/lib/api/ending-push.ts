import { bestEffort } from "@rakazo/logging/best-effort";
import * as SecureStore from "expo-secure-store";
import {
  clearStoredValue,
  isServerReachable,
  sendAsSession,
  subscribeServerReachable,
  writeStoredValue,
} from "./api";
import { savedServers } from "./saved-servers";
import { loadServerSession, parkedAccounts } from "./server-sessions";
import { currentSessionGeneration, settledSessionSnapshot } from "./session";

/**
 * Servers and accounts switched away from that may still notify this device. Only the address, the
 * account and the tries are kept here. The token and headers stay where the switch parked them, so
 * switching back, signing out or removing the server takes them away as before, and the entry goes
 * at its next turn. It also goes once the server answers, or after `MAX_TRIES`.
 */
const ENDING_PUSH_KEY = "rakazo.ending_push";
const MAX_TRIES = 20;
/** Waits this times the square of the failed retries, so twenty tries span weeks, not one day. */
const SPACING_MS = 15 * 60 * 1000;

type EndingPush = { apiBase: string; userId: string; tries: number; triedAt: number };
type Session = { token: string; headers: Record<string, string> };

/** Throws when the store cannot be read, so nothing is written over what it holds. */
async function readEndingPush(): Promise<EndingPush[]> {
  const stored = await SecureStore.getItemAsync(ENDING_PUSH_KEY);
  try {
    const value: unknown = JSON.parse(stored || "[]");
    return Array.isArray(value) ? value.filter((entry) => typeof entry?.apiBase === "string") : [];
  } catch {
    return [];
  }
}

let writes: Promise<unknown> = Promise.resolve();

/** Replaces the entry of one account, or removes it. Changes run one at a time. */
function record(entry: EndingPush, keep: boolean): Promise<unknown> {
  const change = async () => {
    const next = (await readEndingPush()).filter(
      ({ apiBase, userId }) => apiBase !== entry.apiBase || userId !== entry.userId,
    );
    if (keep) next.push(entry);
    if (next.length) await writeStoredValue(ENDING_PUSH_KEY, JSON.stringify(next));
    else await clearStoredValue(ENDING_PUSH_KEY);
  };
  writes = bestEffort("save the servers still to stop notifying", writes.then(change));
  return writes;
}

/**
 * Requests on their way, by server, until their outcome is saved. A switch back waits, so they
 * cannot undo what it registers, and so does a retry, so one try is not sent or counted twice.
 */
export const endingPush = new Map<string, Promise<unknown>>();

function send(entry: EndingPush, { token, headers }: Session): Promise<unknown> {
  const { apiBase } = entry;
  const attempt = async () => {
    const session = { apiBase, token, headers };
    const delivered =
      (await sendAsSession(session, "/rpc/notifications/unregisterPush")) === "delivered";
    const tries = entry.tries + 1;
    await record({ ...entry, tries, triedAt: Date.now() }, !delivered && tries < MAX_TRIES);
  };
  const all = Promise.all([endingPush.get(apiBase), attempt()]).then(() => {
    if (endingPush.get(apiBase) === all) endingPush.delete(apiBase);
  });
  endingPush.set(apiBase, all);
  return all;
}

/** Ends push for a session a switch just parked. Saved first, so stopping the app cannot lose it. */
export async function endPush(apiBase: string, userId: string, session: Session): Promise<void> {
  const entry = { apiBase, userId, tries: 0, triedAt: 0 };
  await record(entry, true);
  void send(entry, session);
}

async function retry(entry: EndingPush): Promise<void> {
  const { apiBase, userId } = entry;
  const generation = currentSessionGeneration();
  const inUse = await settledSessionSnapshot();
  const parked = await loadServerSession(apiBase, userId);
  // A try under way may still change this entry, and one that ended since has changed it.
  if (endingPush.has(apiBase)) return;
  const unchanged = (await readEndingPush()).some(
    (now) =>
      now.apiBase === apiBase &&
      now.userId === userId &&
      now.tries === entry.tries &&
      now.triedAt === entry.triedAt,
  );
  if (!unchanged) return;
  // Checked last, with nothing awaited before the request is on its way: a switch or sign-in under
  // way decides whose session this is, and the next turn tries again.
  if (!inUse.ok || !parked.ok || generation !== currentSessionGeneration()) return;
  if (!parked.value || parked.value.token === inUse.value) {
    await record(entry, false);
    return;
  }
  const listed =
    parkedAccounts().find((account) => account.apiBase === apiBase && account.userId === userId) ??
    savedServers().find((server) => server.apiBase === apiBase);
  await send(entry, { token: parked.value.token, headers: listed?.headers ?? {} });
}

async function retryDue(): Promise<void> {
  for (const entry of await readEndingPush()) {
    if (Date.now() - entry.triedAt >= (entry.tries - 1) ** 2 * SPACING_MS) await retry(entry);
  }
}

let retrying = false;

/** Tries again what is due: when the app opens and when the connection returns. */
export async function retryEndingPush(): Promise<void> {
  if (retrying) return;
  retrying = true;
  await bestEffort("retry ending push", retryDue());
  retrying = false;
}

subscribeServerReachable(() => {
  if (isServerReachable()) void retryEndingPush();
});
