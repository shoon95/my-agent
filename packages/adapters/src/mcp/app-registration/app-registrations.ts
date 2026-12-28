import { randomBytes } from "node:crypto";
import type { SecretStore } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import { z } from "zod";
import { advisoryLock } from "../../locks/advisory-lock.js";
import { persistPreparedSecret } from "../../secrets/secret-persistence.js";
import {
  GOOGLE_ISSUER,
  GOOGLE_SERVER_SCOPES,
  googleScopes,
} from "../oauth/mcp-oauth-default-clients.js";
import type { PreRegisteredClient } from "../oauth/mcp-oauth-material.js";

/**
 * 봇이 사용자 대신 구글에 등록한 앱. 구글의 개인용 설정으로 만든 앱은 만든 계정만 쓸 수 있어,
 * 배포 전체의 기본 앱이 아니라 그 사람의 비밀로 저장한다. 한 번 등록하면 아래 서비스를 모두 연결한다.
 */
const SERVER_SCOPES: Readonly<Record<string, string>> = {
  ...GOOGLE_SERVER_SCOPES,
  "https://docsmcp.googleapis.com": googleScopes("documents", "drive.readonly", "drive.file"),
  "https://sheetsmcp.googleapis.com": googleScopes("spreadsheets", "drive.readonly", "drive.file"),
  "https://slidesmcp.googleapis.com": googleScopes("presentations", "drive.readonly", "drive.file"),
  "https://tasksmcp.googleapis.com": googleScopes("tasks"),
  "https://chatmcp.googleapis.com": googleScopes(
    "chat.spaces.readonly",
    "chat.memberships.readonly",
    "chat.messages.readonly",
    "chat.messages.create",
    "chat.users.readstate",
  ),
};

export const GOOGLE_SERVICES = "Gmail, Calendar, Drive, Docs, Sheets, Slides, Tasks, Chat";
export const GOOGLE_CONSOLE = "https://console.cloud.google.com";
/** 쓸 기능을 켜고 앱을 만드는 일을 한 화면에서 끝내는 구글의 개인용 설정. */
export const GOOGLE_REGISTRATION_URL = `${GOOGLE_CONSOLE}/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=web&isAgent=true`;

const KIND = "mcp-app-registration:google";

const Registration = z.object({ clientId: z.string(), clientSecret: z.string() });
type AppRegistration = z.infer<typeof Registration>;

type StoreDeps = {
  prisma: PrismaClient;
  secretStore: SecretStore;
};

function scopeAt(endpoint: string | null | undefined): string | undefined {
  const origin = URL.parse(endpoint ?? "")?.origin ?? "";
  return Object.hasOwn(SERVER_SCOPES, origin) ? SERVER_SCOPES[origin] : undefined;
}

/** 봇이 대신 등록할 수 있는 서비스인지. */
export function botCanRegister(endpoint: string | null | undefined): boolean {
  return scopeAt(endpoint) !== undefined;
}

const rowsOf = (userId: string) => ({ userId, spaceId: null, organizationId: null, kind: KIND });

export async function hasAppRegistration(
  prisma: Pick<PrismaClient, "secret">,
  userId: string,
): Promise<boolean> {
  return (await prisma.secret.count({ where: rowsOf(userId) })) > 0;
}

/** 이 서버의 로그인에 쓸, 이 사람이 등록한 앱. */
export async function registeredClientFor(
  prisma: Pick<PrismaClient, "secret">,
  secrets: Pick<SecretStore, "load">,
  userId: string,
  endpoint: string | null,
): Promise<PreRegisteredClient | undefined> {
  const scope = scopeAt(endpoint);
  if (!scope) return undefined;
  const row = await prisma.secret.findFirst({
    where: rowsOf(userId),
    orderBy: { createdAt: "desc" },
    select: { id: true, ciphertext: true },
  });
  if (!row) return undefined;
  const plaintext = await secrets.load(row.ciphertext, row.id);
  let saved: AppRegistration;
  try {
    saved = Registration.parse(JSON.parse(plaintext));
  } catch {
    getLogger().warn("a saved app registration could not be read");
    return undefined;
  }
  return {
    client_id: saved.clientId,
    client_secret: saved.clientSecret,
    authorization_server: GOOGLE_ISSUER,
    scope,
    // 이 값이 없으면 구글이 갱신 토큰을 주지 않아 한 시간 뒤 다시 로그인해야 한다.
    authorization_params: "access_type=offline&prompt=consent",
  };
}

/** 이 사람의 등록을 저장한다. 전에 저장한 것이 있으면 바꾼다. */
export async function saveAppRegistration(
  { prisma, secretStore }: StoreDeps,
  scope: { userId: string; spaceId: string },
  registration: AppRegistration,
): Promise<void> {
  const id = randomBytes(12).toString("hex");
  const { ciphertext } = await secretStore.put(
    JSON.stringify(registration),
    {
      operationId: id,
      traceId: id,
      userId: scope.userId,
      spaceId: scope.spaceId,
      signal: new AbortController().signal,
    },
    { recordId: id },
  );
  const replaced = await persistPreparedSecret(prisma, secretStore, { id, ciphertext }, () =>
    prisma.$transaction(async (tx) => {
      await advisoryLock(tx, KIND, scope.userId);
      const old = await tx.secret.findMany({
        where: rowsOf(scope.userId),
        select: { id: true, ciphertext: true },
      });
      await tx.secret.deleteMany({ where: { id: { in: old.map((row) => row.id) } } });
      await tx.secret.create({ data: { id, ...rowsOf(scope.userId), ciphertext } });
      return old;
    }),
  );
  for (const row of replaced)
    await bestEffort(
      "delete a replaced app registration",
      secretStore.delete(row.ciphertext, row.id),
    );
}
