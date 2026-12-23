import type { SignedInDevice } from "@rakazo/contracts";
import {
  END_SIGNED_IN_DEVICE_PATH,
  endSignedInDeviceSchema,
  SIGNED_IN_DEVICES_PATH,
} from "@rakazo/contracts";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, sensitiveSessionMiddleware } from "better-auth/api";
import { parsePairedPhoneDeviceName } from "./phone-pairing.js";

/** Routes that end sessions other than the caller's own sign-out. Recorded per deleted session. */
export const REVOCATION_PATHS = new Set([
  "/revoke-session",
  "/revoke-sessions",
  "/revoke-other-sessions",
  "/phone-pairing/revoke",
  END_SIGNED_IN_DEVICE_PATH,
]);

/** The first match names it: browsers built on another one carry its name as well. */
const BROWSERS = [
  [/Electron\//, "Rakazo"],
  [/Edg(?:A|iOS)?\//, "Edge"],
  [/OPR\//, "Opera"],
  [/Whale\//, "Whale"],
  [/SamsungBrowser\//, "Samsung Internet"],
  [/Firefox\/|FxiOS\//, "Firefox"],
  [/Chrome\/|CriOS\//, "Chrome"],
  [/Version\/.*Safari\//, "Safari"],
] as const;
const SYSTEMS = [
  [/Android/, "Android"],
  [/iPhone|iPad/, "iOS"],
  [/Windows NT/, "Windows"],
  [/Macintosh/, "macOS"],
  [/CrOS/, "ChromeOS"],
  [/Linux/, "Linux"],
] as const;

const PHONE_APP = /^Rakazo\/\S+ \((.{0,160}); (\w+)\)$/;

/** What to call the device a sign-in came from, or null when it only named an HTTP library. */
export function signedInDeviceName(userAgent: string | null | undefined): string | null {
  if (!userAgent) return null;
  const paired = parsePairedPhoneDeviceName(userAgent);
  if (paired) return paired;
  const [, model, phone] = PHONE_APP.exec(userAgent) ?? [];
  if (phone) return model ? `${model} (${phone})` : phone;
  const browser = BROWSERS.find(([pattern]) => pattern.test(userAgent))?.[1];
  const system = SYSTEMS.find(([pattern]) => pattern.test(userAgent))?.[1];
  return browser && system ? `${browser} (${system})` : null;
}

/** Whether a renewal says better which device this is than its sign-in did. */
function namesDeviceBetter(seen: string | null | undefined, stored: string | null | undefined) {
  if (!seen || !signedInDeviceName(seen)) return false;
  if (!signedInDeviceName(stored)) return true;
  // The app's sign-in page is a browser, so that is all a sign-in there could name.
  return PHONE_APP.test(seen) && !PHONE_APP.test(stored!) && !parsePairedPhoneDeviceName(stored);
}

/** Shows people where they are signed in and ends one of those sign-ins, for a lost phone. */
export function signedInDevices(): BetterAuthPlugin {
  return {
    id: "signed-in-devices",
    init: () => ({
      options: {
        databaseHooks: {
          session: {
            update: {
              before: async (_session, ctx) => {
                const stored = ctx?.context.session?.session;
                const seen = ctx?.headers?.get("user-agent");
                if (stored && namesDeviceBetter(seen, stored.userAgent))
                  return { data: { userAgent: seen } };
              },
            },
          },
        },
      },
    }),
    endpoints: {
      listSignedInDevices: createAuthEndpoint(
        SIGNED_IN_DEVICES_PATH,
        { method: "GET", use: [sensitiveSessionMiddleware] },
        async (ctx) => {
          ctx.setHeader("cache-control", "no-store");
          const { session: own, user } = ctx.context.session;
          const sessions = await ctx.context.internalAdapter.listSessions(user.id, {
            onlyActiveSessions: true,
          });
          const devices: SignedInDevice[] = sessions
            .sort(
              (a, b) =>
                Number(b.id === own.id) - Number(a.id === own.id) ||
                b.updatedAt.getTime() - a.updatedAt.getTime(),
            )
            .map((session) => ({
              sessionId: session.id,
              name: signedInDeviceName(session.userAgent),
              lastUsedAt: session.updatedAt.toISOString(),
              current: session.id === own.id,
            }));
          return ctx.json({ devices });
        },
      ),
      endSignedInDevice: createAuthEndpoint(
        END_SIGNED_IN_DEVICE_PATH,
        { method: "POST", body: endSignedInDeviceSchema, use: [sensitiveSessionMiddleware] },
        async (ctx) => {
          const sessions = await ctx.context.internalAdapter.listSessions(
            ctx.context.session.user.id,
            { onlyActiveSessions: true },
          );
          const target = sessions.find((session) => session.id === ctx.body.sessionId);
          // Someone else's device reads as one that is not there.
          if (!target) throw new APIError("NOT_FOUND", { message: "Device not found" });
          await ctx.context.internalAdapter.deleteSession(target.token);
          return ctx.json({ status: true });
        },
      ),
    },
  };
}
