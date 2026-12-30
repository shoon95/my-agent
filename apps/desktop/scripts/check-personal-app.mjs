import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { _electron } from "@playwright/test";

// 만든 모아 앱이 이 Mac에서 정말 켜지는지 본다. 빈 임시 자료로 켜므로 쓰던 앱의
// 로그인, 링크 연결, 페이지 앱은 건드리지 않는다.
// 사용법: node scripts/check-personal-app.mjs <앱 경로> [화면을 저장할 PNG]

const [appPath, screenshot] = process.argv.slice(2);
if (!appPath) throw new Error("앱 경로를 적어 주세요.");
const bundle = path.resolve(appPath);

function expectName(where, name) {
  if (!name.normalize("NFC").includes("모아")) throw new Error(`${where}: "${name}"`);
  console.log(`${where}: ${name}`);
}

const displayName = execFileSync(
  "osascript",
  [
    "-l",
    "JavaScript",
    "-e",
    'function run([file]) { ObjC.import("Foundation"); return $.NSFileManager.defaultManager.displayNameAtPath(file).js; }',
    bundle,
  ],
  { encoding: "utf8" },
).trim();
expectName("파인더에 보이는 이름", displayName);

const userData = await mkdtemp(path.join(tmpdir(), "moa-check-"));
try {
  const { RAKAZO_WEB_URL: _url, ...env } = process.env;
  const app = await _electron.launch({
    executablePath: path.join(bundle, "Contents", "MacOS", path.basename(bundle, ".app")),
    env: { ...env, RAKAZO_PERFORMANCE_USER_DATA: userData, RAKAZO_FORCE_SETUP: "1" },
  });
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState();
    expectName("첫 화면의 제목", await page.title());
    const name = await app.evaluate(({ app: electron }) => electron.name);
    if (name !== "Rakazo") throw new Error(`로그인 자료를 찾는 이름이 바뀌었어요: "${name}"`);
    await sleep(5_000);
    // 신호로 죽으면 exitCode는 null이고 signalCode만 남는다.
    const { exitCode, signalCode } = app.process();
    if (exitCode !== null || signalCode !== null)
      throw new Error(`켠 뒤에 스스로 꺼졌어요: ${signalCode ?? exitCode}`);
    if (screenshot) {
      await page.bringToFront();
      execFileSync("screencapture", ["-x", path.resolve(screenshot)]);
    }
  } finally {
    await app.close();
  }
} finally {
  await rm(userData, { recursive: true, force: true });
}
console.log("앱이 켜지고 5초 뒤에도 그대로 있어요.");
