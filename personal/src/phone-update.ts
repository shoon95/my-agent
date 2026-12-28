import { createReadStream, readFileSync, statSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

/** 폰 앱이 새 화면을 찾는 곳. 주소는 apps/mobile/app.config.ts와 같아야 한다. */
export const updatePath = "/app-update";
const assets = updatePath + "/assets/";

/**
 * `ops/phone-update.mjs`가 만든 새 화면을 폰 앱에 내준다. 내용은 공개 저장소의 화면 코드라 로그인을
 * 묻지 않는다. 앱은 서명이 맞는 것만 받으므로 이 폴더에 무엇을 넣어도 폰에서 돌릴 수는 없다.
 */
export class PhoneUpdate {
  constructor(private readonly dir: string) {}

  serve(path: string, runtime: unknown, res: ServerResponse, head = false) {
    if (path === updatePath) this.manifest(runtime, res, head);
    else this.asset(path, res, head);
  }

  private manifest(runtime: unknown, res: ServerResponse, head: boolean) {
    const headers = {
      "expo-protocol-version": "1",
      "expo-sfv-version": "0",
      "Cache-Control": "private, no-store",
    };
    let update: { body: string; signature: string };
    try {
      // 폰에 깔린 앱의 지문이 파일 이름이다. 맞는 것이 없으면 새 화면이 없다고 답한다.
      if (typeof runtime !== "string" || !/^[0-9a-f]{40}$/.test(runtime))
        throw Error("Unknown runtime");
      update = JSON.parse(
        readFileSync(join(this.dir, runtime + ".json"), "utf8"),
      );
    } catch {
      res.writeHead(204, headers).end();
      return;
    }
    res.writeHead(200, {
      ...headers,
      "Content-Type": "application/expo+json",
      "expo-signature": update.signature,
    });
    res.end(head ? undefined : update.body);
  }

  private asset(path: string, res: ServerResponse, head: boolean) {
    const name = path.startsWith(assets) ? path.slice(assets.length) : "";
    const file = join(this.dir, "assets", name);
    const found =
      /^[0-9a-f]{64}$/.test(name) && statSync(file, { throwIfNoEntry: false });
    if (!found || !found.isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Length": found.size,
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    });
    if (head) {
      res.end();
      return;
    }
    void pipeline(createReadStream(file), res).catch(() => res.destroy());
  }
}
