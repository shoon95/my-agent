import {
  createServer,
  request,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { readFileSync, rmSync } from "node:fs";

import { browserRpc, openMailBrowser, naverRequest } from "./mail-browser";
import { Problem } from "./domain";
import type { loginSettings } from "./login-settings";
import type { PhoneDownload } from "./phone";
import { updatePath } from "./phone-update";
import type { naverPages } from "./naver-page";

export const appHost = "127.0.0.1:18494";

const mount = "/ext/moa/";

/** How often a response still being sent asks whether its device is signed in. */
const signInCheckMs = 30000;

/** The account behind these credentials, or null once signed out. Throws when core cannot say. */
async function coreAccount(headers: Record<string, string>, port: number) {
  const r = await fetch(
    "http://127.0.0.1:" + port + "/api/auth/get-session?disableRefresh=true",
    {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    },
  );
  if (r.status === 401 || r.status === 403) return null;
  if (!r.ok) throw Error("Account check failed");
  return (await r.json()) as {
    user?: { id?: string; email?: string };
    session?: { userId?: string; id?: string };
  } | null;
}

/** The account allowed here, false when there is none, or null when core cannot say. */
async function verifiedAccount(
  headers: Record<string, string>,
  ownerPath: string,
  workspaceOwner: string,
  port: number,
) {
  if (!headers.cookie && !headers.authorization) return false;
  let owner: string;
  try {
    owner = readFileSync(ownerPath, "utf8").trim();
  } catch {
    return false;
  }
  if (!owner || owner !== workspaceOwner) return false;
  try {
    const data = await coreAccount(headers, port);
    if (!data?.user?.id || data.session?.userId !== data.user.id) return false;
    return {
      primary: data.user.id === owner,
      owner: data.user.id,
      session: data.session.id ?? "",
      before: data.user.email ?? "",
    };
  } catch {
    return null;
  }
}

// Serve the same authenticated app over the private socket and optional HTTPS gateway.
// Strip app credentials before dispatching to the meeting service.
export function bindRakazo(
  socket: string | { host: "127.0.0.1"; port: number; publicHost: string },
  owner: string,
  personal: (req: IncomingMessage, res: ServerResponse) => void,
  port = 18494,
  phone?: PhoneDownload,
  settings?: ReturnType<typeof loginSettings>,
  member?: (id: string) => typeof personal | undefined,
  workspaceOwner = readFileSync(owner, "utf8").trim(),
  pages?: ReturnType<typeof naverPages>,
) {
  const upstream = { hostname: "127.0.0.1", port };
  const external = typeof socket !== "string";
  const host = external ? socket.publicHost : appHost;
  if (external && !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host))
    throw Error("Invalid public host");
  const origin = (external ? "https://" : "http://") + host;
  if (!external) rmSync(socket, { force: true });
  const valid = (req: IncomingMessage) =>
    req.headers.host === host &&
    req.url?.startsWith("/") &&
    !req.url.startsWith("//");
  // The upstream viewer runs in a CSP sandbox with an opaque origin. Only GETs
  // under its capability path may use this origin. Drop ambient credentials and
  // let the upstream screen proxy check the lease, signature and expiry.
  const prepareScreen = (req: IncomingMessage) => {
    if (
      req.method !== "GET" ||
      !req.url ||
      !/^\/{1,2}novnc\/session\/(view|control)\/[A-Za-z0-9._-]+\//.test(req.url)
    )
      return false;
    const path = req.url.replace(/^\/\//, "/");
    const raw = path.split("?")[0]!;
    if (
      raw.includes("\\") ||
      raw.includes("%") ||
      raw.split("/").some((s) => s === "." || s === "..")
    )
      return false;
    req.url = path;
    delete req.headers.cookie;
    delete req.headers.authorization;
    return req.headers.origin === "null";
  };
  const server = createServer(async (req, res) => {
    const screen = prepareScreen(req);
    if (
      !valid(req) ||
      (external &&
        !screen &&
        req.headers.origin &&
        req.headers.origin !== origin &&
        !(req.headers.origin === "rakazo://" && !req.headers["sec-fetch-site"]))
    ) {
      res.writeHead(403).end();
      return;
    }
    if (
      external &&
      phone &&
      (req.method === "GET" || req.method === "HEAD") &&
      req.url!.startsWith("/install/")
    ) {
      phone.serve(req.url!, res, req.method === "HEAD");
      return;
    }
    if (
      external &&
      phone &&
      (req.method === "GET" || req.method === "HEAD") &&
      (req.url === updatePath || req.url!.startsWith(updatePath + "/"))
    ) {
      phone.updates.serve(
        req.url!,
        req.headers["expo-runtime-version"],
        res,
        req.method === "HEAD",
      );
      return;
    }
    if (req.url!.startsWith(mount)) {
      res.setHeader("Cache-Control", "no-store");
      const mobile = req.headers["x-moa-mobile"] === "1";
      if (
        mobile &&
        (!req.headers.authorization?.startsWith("Bearer ") ||
          req.headers["sec-fetch-site"] ||
          req.headers.origin)
      ) {
        res.writeHead(403).end();
        return;
      }
      const credentials: Record<string, string> = mobile
        ? { authorization: req.headers.authorization! }
        : { cookie: req.headers.cookie || "" };
      const actor = await verifiedAccount(
        credentials,
        owner,
        workspaceOwner,
        port,
      );
      const target =
        actor && (actor.primary ? personal : member?.(actor.owner));
      // Chrome can classify the launcher's redirect from a different loopback
      // port as same-site. Only the fixed, grant-checked landing document may
      // receive that navigation. The app and all APIs remain same-origin.
      if (req.url === mount + "login-settings/open") {
        const site = req.headers["sec-fetch-site"];
        if (
          external ||
          mobile ||
          !settings ||
          !actor ||
          !actor.primary ||
          req.method !== "GET" ||
          req.headers.origin ||
          (req.headers["sec-fetch-mode"] &&
            req.headers["sec-fetch-mode"] !== "navigate") ||
          (site && !["none", "same-site", "same-origin"].includes(String(site)))
        ) {
          res.writeHead(403).end();
          return;
        }
        return settings(req, res, actor, "mac-launch");
      }
      // 본체가 잠시 답하지 않는 것은 거절이 아니다. 403이면 폰이 알림 연결을 그만둔다.
      if (actor === null) {
        res
          .writeHead(503, { "Content-Type": "text/plain;charset=utf-8" })
          .end("본체가 답하지 않아요. 잠시 뒤 다시 시도해 주세요.");
        return;
      }
      if (
        (req.headers.origin && req.headers.origin !== origin) ||
        (req.headers["sec-fetch-site"] &&
          !["same-origin", "none"].includes(
            req.headers["sec-fetch-site"] as string,
          )) ||
        !actor ||
        !target
      ) {
        res
          .writeHead(403, { "Content-Type": "text/plain;charset=utf-8" })
          .end("개인 비서가 연결된 계정으로 로그인해 주세요.");
        return;
      }
      if (req.url === mount + "naver") {
        if (
          req.method !== "POST" ||
          (!mobile && req.headers.origin !== origin) ||
          req.headers["x-personal"] !== "1"
        ) {
          res.writeHead(403).end();
          return;
        }
        req.resume();
        res.setHeader("Content-Type", "application/json");
        try {
          const space = req.headers["x-rakazo-space-id"];
          if (
            space !== undefined &&
            (typeof space !== "string" || !/^[a-z0-9-]{8,80}$/i.test(space))
          )
            throw new Problem("개인 공간을 확인해 주세요.");
          const core = browserRpc(port, credentials, space);
          const data = await openMailBrowser(
            actor.owner,
            core,
            mobile,
            () => !res.destroyed,
            naverRequest(
              req.headers["x-naver-view"],
              req.headers["x-naver-nonce"],
            ),
            pages,
          );
          res.end(JSON.stringify(data));
        } catch (e) {
          if (!res.destroyed)
            res.writeHead(400).end(
              JSON.stringify({
                error:
                  e instanceof Problem
                    ? e.message
                    : "브라우저 연결을 확인하고 다시 열어 주세요.",
              }),
            );
        }
        return;
      }
      if (req.url === mount + "login-settings") {
        if (
          !actor.primary ||
          !settings ||
          (!mobile && req.method !== "GET" && req.headers.origin !== origin)
        ) {
          res.writeHead(403).end();
          return;
        }
        return settings(
          req,
          res,
          actor,
          !external && !mobile ? "local" : "remote",
        );
      }
      if (req.url === mount + "installer") {
        // 폰 앱은 새로 깔아야 하는지만 묻는다.
        if (mobile && req.method === "GET" && actor.primary && phone) {
          const latest = phone.latest();
          res
            .writeHead(latest ? 200 : 404, {
              "Content-Type": "application/json",
            })
            .end(JSON.stringify(latest));
          return;
        }
        if (
          !actor.primary ||
          !phone ||
          external ||
          mobile ||
          req.method !== "POST" ||
          req.headers.origin !== origin ||
          req.headers["x-personal"] !== "1"
        ) {
          res.writeHead(403).end();
          return;
        }
        const data = phone.issue();
        res
          .writeHead(data ? 200 : 404, { "Content-Type": "application/json" })
          .end(JSON.stringify(data));
        return;
      }
      req.url = req.url!.slice(mount.length - 1);
      delete req.headers.cookie;
      delete req.headers.authorization;
      req.headers.host = "127.0.0.1:18491";
      if (mobile || req.headers.origin)
        req.headers.origin = "http://127.0.0.1:18491";
      if (!mobile) delete req.headers["x-moa-mobile"];
      // Its close event passed while the account was checked, so nothing would end the check below.
      if (res.destroyed) return;
      const signInCheck = setInterval(() => {
        void coreAccount(credentials, port).then(
          (data) => {
            if (data?.user?.id !== actor.owner) res.destroy();
          },
          () => undefined,
        );
      }, signInCheckMs);
      res.on("close", () => clearInterval(signInCheck));
      target(req, res);
      return;
    }
    const fwd = request(
      { ...upstream, method: req.method, path: req.url, headers: req.headers },
      (reply) => {
        if (external && reply.headers["set-cookie"]) {
          reply.headers["set-cookie"] = reply.headers["set-cookie"].map(
            (value) =>
              /;\s*Secure(?:;|$)/i.test(value) ? value : value + "; Secure",
          );
        }
        res.writeHead(reply.statusCode || 502, reply.headers);
        reply.on("error", () => res.destroy());
        reply.pipe(res);
      },
    );
    fwd.on("error", () => {
      if (res.headersSent) res.destroy();
      else
        res
          .writeHead(502, { "Content-Type": "text/plain;charset=utf-8" })
          .end("Rakazo 서버에 연결할 수 없어요.");
    });
    res.on("close", () => fwd.destroy());
    req.on("error", () => fwd.destroy());
    req.pipe(fwd);
  });
  server.on("upgrade", (req, client, head) => {
    const screen = prepareScreen(req);
    if (
      !valid(req) ||
      req.url!.startsWith(mount) ||
      (!screen &&
        req.headers.origin &&
        req.headers.origin !== origin &&
        !(req.headers.origin === "rakazo://" && !req.headers["sec-fetch-site"]))
    ) {
      client.destroy();
      return;
    }
    const fwd = request({ ...upstream, path: req.url, headers: req.headers });
    fwd.on("error", () => client.destroy());
    fwd.on("response", (reply) => {
      reply.resume();
      client.destroy();
    });
    fwd.on("upgrade", (reply, remote, first) => {
      client.on("error", () => remote.destroy());
      remote.on("error", () => client.destroy());
      const headers = [];
      for (let i = 0; i < reply.rawHeaders.length; i += 2)
        headers.push(reply.rawHeaders[i] + ": " + reply.rawHeaders[i + 1]);
      client.write(
        "HTTP/1.1 101 Switching Protocols\r\n" +
          headers.join("\r\n") +
          "\r\n\r\n",
      );
      if (head.length) remote.write(head);
      if (first.length) client.write(first);
      client.pipe(remote).pipe(client);
    });
    fwd.end();
  });
  server.requestTimeout = 3600000;
  return external
    ? server.listen(socket.port, socket.host)
    : server.listen(socket);
}
