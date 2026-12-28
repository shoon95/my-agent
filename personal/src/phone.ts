import { randomUUID } from "node:crypto";
import {
  createReadStream,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import type { ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { PhoneUpdate } from "./phone-update";

// This link grants only the signed installer. Account pairing has its own short-lived code.
export class PhoneDownload {
  /** 새로 깔지 않고 받는 새 화면. 설치 파일 옆에 둔다. */
  readonly updates: PhoneUpdate;
  constructor(
    readonly host: string,
    private readonly apk: string,
    private readonly linkFile: string,
  ) {
    this.updates = new PhoneUpdate(join(dirname(apk), "updates"));
  }

  private path(create: boolean): string | null {
    try {
      if (create && !statSync(this.linkFile, { throwIfNoEntry: false }))
        writeFileSync(this.linkFile, randomUUID() + "\n", {
          flag: "wx",
          mode: 0o600,
        });
      const key = readFileSync(this.linkFile, "utf8").trim();
      return /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(key)
        ? "/install/" + key + "/Agent.apk"
        : null;
    } catch {
      return null;
    }
  }

  issue() {
    if (!statSync(this.apk, { throwIfNoEntry: false })?.isFile()) return null;
    const path = this.path(true);
    return path ? { url: "https://" + this.host + path } : null;
  }

  serve(path: string, res: ServerResponse, head = false) {
    if (path !== this.path(false)) {
      res.writeHead(404).end();
      return;
    }
    const apk = statSync(this.apk, { throwIfNoEntry: false });
    if (!apk?.isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": "application/vnd.android.package-archive",
      "Content-Disposition": 'attachment; filename="Agent.apk"',
      "Content-Length": apk.size,
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex, nofollow",
      "X-Content-Type-Options": "nosniff",
    });
    if (head) {
      res.end();
      return;
    }
    void pipeline(createReadStream(this.apk), res).catch(() => res.destroy());
  }
}
