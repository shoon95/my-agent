import { execFile } from "node:child_process";
import { readFileSync, unlinkSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { homedir } from "node:os";
import { timingSafeEqual } from "node:crypto";

export type OwnerSession = { owner: string; session: string; before: string };
type Change = OwnerSession & {
  email: string;
  password: string;
  current: string;
  macAuthorized: boolean;
};
type Result = { ok?: boolean; email?: string; error?: string };
type Save = (input: Change) => Promise<Result>;

export function runChange(root: string): Save {
  return (input) =>
    new Promise((resolve) => {
      const source = readFileSync(
        join(root, "app/ops/owner-account.mjs"),
        "utf8",
      );
      const publicKey = readFileSync(
        join(root, "mac-owner.pub"),
        "ascii",
      ).trim();
      const child = execFile(
        "docker",
        [
          "compose",
          "exec",
          "-T",
          "-w",
          "/app/packages/auth",
          "api",
          "node",
          "--input-type=module",
          "-e",
          source,
          "change",
        ],
        {
          cwd: join(homedir(), ".local/share/rakazo-core"),
          timeout: 30000,
          maxBuffer: 32000,
        },
        (_, stdout) => {
          try {
            resolve(JSON.parse(stdout));
          } catch {
            resolve({ error: "server" });
          }
        },
      );
      child.stdin?.on("error", () => {});
      child.stdin?.end(JSON.stringify({ ...input, publicKey }) + "\n");
    });
}

export function loginSettings(root: string, save: Save = runChange(root)) {
  const file = join(root, "mac-login-grant");
  let changing = false;
  let failures: number[] = [];
  function trusted(cookie: string) {
    const token = /(?:^|;\s*)owner_setup=([0-9a-f]{64})(?:;|$)/.exec(
      cookie,
    )?.[1];
    if (!token) return false;
    try {
      const age = Date.now() - statSync(file).mtimeMs;
      return (
        age >= -1000 &&
        age < 600000 &&
        timingSafeEqual(Buffer.from(token), readFileSync(file))
      );
    } catch {
      return false;
    }
  }
  return async (
    req: IncomingMessage,
    res: ServerResponse,
    actor: OwnerSession,
    access: "local" | "remote" | "mac-launch",
  ) => {
    const send = (code: number, data: Result & { trusted?: boolean }) => {
      res
        .writeHead(code, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        })
        .end(JSON.stringify(data));
    };
    if (!actor.owner || !actor.session || !actor.before)
      return send(403, { error: "session" });
    const local = access !== "remote";
    const macAuthorized = local && trusted(req.headers.cookie || "");
    if (access === "mac-launch") {
      if (!macAuthorized || req.method !== "GET")
        return send(403, { error: "session" });
      // Commit a document on the app port before navigating. A 3xx would
      // keep the original cross-port redirect chain. No secrets in the URL.
      res
        .writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
          "Content-Security-Policy":
            "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
          "X-Content-Type-Options": "nosniff",
        })
        .end(
          '<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/ext/moa/#account"><title>로그인 설정</title><a href="/ext/moa/#account">로그인 설정 열기</a>',
        );
      return;
    }
    if (req.method === "GET")
      return send(200, { email: actor.before, trusted: macAuthorized });
    if (
      req.method !== "POST" ||
      req.headers["x-personal"] !== "1" ||
      req.headers["content-type"]?.split(";")[0] !== "application/json"
    )
      return send(403, { error: "request" });
    let data;
    try {
      let size = 0;
      const chunks: Buffer[] = [];
      for await (const piece of req) {
        size += piece.length;
        if (size > 4096) return send(413, { error: "request" });
        chunks.push(piece);
      }
      data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return send(400, { error: "request" });
    }
    if (
      typeof data?.email !== "string" ||
      typeof data.password !== "string" ||
      data.email.length > 254 ||
      data.password.length > 128
    )
      return send(400, { error: "request" });
    // Check again after reading the request. An expired setup window never
    // authorizes a password change, even when the browser stays open.
    const granted = macAuthorized && trusted(req.headers.cookie || "");
    failures = failures.filter((t) => t > Date.now() - 900000);
    if (!granted && failures.length >= 5) return send(429, { error: "slow" });
    if (!granted && !data.current) return send(403, { error: "current" });
    if (changing) return send(409, { error: "busy" });
    changing = true;
    try {
      const result = await save({
        ...actor,
        email: data.email,
        password: data.password,
        current: typeof data.current === "string" ? data.current : "",
        macAuthorized: granted,
      });
      if (!result.ok) {
        if (result.error === "current") failures.push(Date.now());
        return send(result.error === "server" ? 503 : 400, {
          error: result.error || "server",
        });
      }
      failures = [];
      try {
        unlinkSync(file);
      } catch {}
      if (local)
        res.setHeader(
          "Set-Cookie",
          "owner_setup=; HttpOnly; Path=/ext/moa/login-settings; SameSite=Strict; Max-Age=0",
        );
      return send(200, { ok: true, email: result.email });
    } catch {
      return send(503, { error: "server" });
    } finally {
      changing = false;
    }
  };
}
