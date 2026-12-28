import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

const computer = path.resolve(import.meta.dirname, "../../computer");

// 진짜 esbuild는 컴퓨터 이미지를 만들 때만 있다. 여기서는 embed.html에서 스크립트를 꺼내고
// 합친 결과로 바꿔 넣는 부분만 본다.
it.skipIf(process.platform === "win32")("puts the bundled script back into the real page", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "bundle-screen-"));
  try {
    copyFileSync(path.join(computer, "embed.html"), path.join(dir, "embed.html"));
    writeFileSync(path.join(dir, "esbuild"), '#!/bin/sh\ncp "$1" "$SEEN"\necho "BUNDLED\\\\n&"\n', {
      mode: 0o755,
    });
    const seen = path.join(dir, "seen.js");
    const out = path.join(dir, "out.html");
    execFileSync("sh", [path.join(computer, "bundle-screen.sh"), dir, out], {
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, SEEN: seen },
    });
    const source = readFileSync(path.join(dir, "embed.html"), "utf8");
    const [before, rest] = source.split('<script type="module">\n') as [string, string];
    const end = rest.indexOf("</script>");
    const entry = rest.slice(0, rest.lastIndexOf("\n", end) + 1);
    expect(entry).toContain('from "./core/rfb.js"');
    expect(readFileSync(seen, "utf8")).toBe(entry);
    const page = readFileSync(out, "utf8");
    expect(page.startsWith(`${before}<script type="module">\nBUNDLED`)).toBe(true);
    expect(page.endsWith(rest.slice(entry.length))).toBe(true);
    expect(page).not.toContain("./core/rfb.js");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
