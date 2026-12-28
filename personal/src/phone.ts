import { randomUUID } from "node:crypto";
import {
  closeSync,
  createReadStream,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
} from "node:fs";
import type { ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { inflateRawSync } from "node:zlib";
import { PhoneUpdate } from "./phone-update";

/**
 * 설치 파일에 든 앱 지문. 폰에 깔린 앱의 지문과 다르면 새로 깔아야 한다.
 * 올리는 중이라 읽지 못하거나 지문이 없는 옛 파일이면 null이다.
 */
export function apkFingerprint(apk: string): string | null {
  let file: number | undefined;
  try {
    const fd = (file = openSync(apk, "r"));
    const { size } = fstatSync(fd);
    const read = (at: number, length: number) => {
      if (at + length > size) throw Error("Short");
      const data = Buffer.alloc(length);
      if (readSync(fd, data, 0, length, at) !== length) throw Error("Short");
      return data;
    };
    // APK는 zip이다. 끝에 있는 목차에서 assets/fingerprint가 놓인 자리를 찾는다.
    const tail = read(Math.max(0, size - 65_557), Math.min(size, 65_557));
    const end = tail.lastIndexOf("PK\x05\x06", undefined, "latin1");
    if (end < 0) return null;
    const list = read(tail.readUInt32LE(end + 16), tail.readUInt32LE(end + 12));
    for (let at = 0; at + 46 <= list.length;) {
      const name = list.readUInt16LE(at + 28);
      if (list.toString("utf8", at + 46, at + 46 + name) === fingerprintFile) {
        const packed = list.readUInt32LE(at + 20);
        if (packed > 1000) return null;
        const start = list.readUInt32LE(at + 42);
        const head = read(start, 30);
        const body = read(
          start + 30 + head.readUInt16LE(26) + head.readUInt16LE(28),
          packed,
        );
        const text = list.readUInt16LE(at + 10)
          ? inflateRawSync(body, { maxOutputLength: 1000 })
          : body;
        const found = text.toString("utf8").trim();
        return /^[0-9a-f]{40}$/.test(found) ? found : null;
      }
      at += 46 + name + list.readUInt16LE(at + 30) + list.readUInt16LE(at + 32);
    }
    return null;
  } catch {
    return null;
  } finally {
    if (file !== undefined) closeSync(file);
  }
}
const fingerprintFile = "assets/fingerprint";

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

  /** 폰이 새로 깔아야 하는지 스스로 견줄 값과 설치 주소. */
  latest() {
    const runtime = apkFingerprint(this.apk);
    const link = runtime && this.issue();
    return link ? { ...link, runtime } : null;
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
