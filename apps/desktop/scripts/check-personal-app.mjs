import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { _electron } from "@playwright/test";

// 만든 모아 앱이 이 Mac에서 정말 켜지는지 본다. 빈 임시 자료로 켜므로 쓰던 앱의
// 로그인, 키체인, 링크 연결, 페이지 앱은 건드리지 않는다.
// 사용법: node scripts/check-personal-app.mjs <앱 경로> [화면을 저장할 PNG]

const [appPath, screenshot] = process.argv.slice(2);
if (!appPath) throw new Error("앱 경로를 적어 주세요.");
const bundle = path.resolve(appPath);

function expectName(where, name) {
  if (!name.normalize("NFC").includes("모아")) throw new Error(`${where}: "${name}"`);
  console.log(`${where}: ${name}`);
}

const osascript = (...args) => execFileSync("osascript", args, { encoding: "utf8" }).trim();
const askMac = (expression, value) =>
  osascript(
    "-l",
    "JavaScript",
    "-e",
    `function run([value]) { ObjC.import("AppKit"); return ${expression}.js; }`,
    String(value),
  );

expectName(
  "파인더에 보이는 이름",
  askMac("$.NSFileManager.defaultManager.displayNameAtPath(value)", bundle),
);

const userData = await mkdtemp(path.join(tmpdir(), "moa-check-"));
try {
  const { RAKAZO_WEB_URL: _url, ...env } = process.env;
  const app = await _electron.launch({
    executablePath: path.join(bundle, "Contents", "MacOS", path.basename(bundle, ".app")),
    // 없으면 쓰던 앱의 키체인 항목을 찾아 암호 창이 뜬다.
    args: ["--use-mock-keychain"],
    env: { ...env, RAKAZO_PERFORMANCE_USER_DATA: userData, RAKAZO_FORCE_SETUP: "1" },
  });
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState();
    expectName("첫 화면의 제목", await page.title());
    const name = await app.evaluate(({ app: electron }) => electron.name);
    if (name !== "Rakazo") throw new Error(`로그인 자료를 찾는 이름이 바뀌었어요: "${name}"`);
    const { pid } = app.process();
    expectName(
      "Dock에 보이는 이름",
      askMac(
        "$.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(value)).localizedName",
        pid,
      ),
    );
    await sleep(5_000);
    // 신호로 죽으면 exitCode는 null이고 signalCode만 남는다.
    const { exitCode, signalCode } = app.process();
    if (exitCode !== null || signalCode !== null)
      throw new Error(`켠 뒤에 스스로 꺼졌어요: ${signalCode ?? exitCode}`);
    // GitHub의 맥에서만 본다. 메뉴 막대를 읽으려면 손쉬운 사용 권한이 필요하다.
    if (screenshot) {
      expectName(
        "메뉴 막대의 이름",
        osascript(
          "-e",
          `tell application "System Events" to get name of menu bar item 2 of menu bar 1 of (first process whose unix id is ${pid})`,
        ),
      );
      // 실제로 암호화해 보아야, 뒤이어 키체인에 아무것도 남지 않았는지 볼 수 있다.
      await app.evaluate(async ({ safeStorage }) => {
        if (
          !safeStorage.isEncryptionAvailable() ||
          !(await safeStorage.isAsyncEncryptionAvailable())
        )
          throw new Error("암호화를 쓸 수 없어요.");
        safeStorage.encryptString("probe");
        await safeStorage.encryptStringAsync("probe");
      });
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
