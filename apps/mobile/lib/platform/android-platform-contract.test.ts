import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { normalizeApiBase } from "../api/endpoint.js";

const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

describe("Android mobile platform contract", () => {
  it("keeps Server Save in an Android card header and preserves the iOS sheet", () => {
    const layout = readFileSync(resolve(mobileRoot, "app/_layout.tsx"), "utf8");
    const server = readFileSync(resolve(mobileRoot, "app/server.tsx"), "utf8");
    const serverOptions = layout.match(/name="server"\s+options=\{\{([\s\S]*?)\}\}/)?.[1];

    expect(serverOptions).toBeDefined();
    expect(serverOptions).toContain('presentation: Platform.OS === "ios" ? "formSheet" : "card"');
    expect(serverOptions).toContain("sheetAllowedDetents: [0.6, 1]");
    expect(serverOptions).toContain("sheetGrabberVisible: true");
    // 저장은 다른 설정 화면과 같은 머리글 단추를 쓴다.
    expect(server).toMatch(
      /useScreenHeader\(\{\s+action: \{\s+label: pending \? t`Checking…` : t`Save`/,
    );
  });

  it("shares its notification endpoint cases with the app's server URL check", () => {
    const cases: [string, boolean][] = JSON.parse(
      readFileSync(
        resolve(
          mobileRoot,
          "modules/rakazo-notifications/android/src/test/resources/endpoint-allowlist-cases.json",
        ),
        "utf8",
      ),
    );
    expect(cases.length).toBeGreaterThan(0);
    for (const [endpoint, allowed] of cases) {
      expect({ endpoint, allowed: normalizeApiBase(endpoint).ok }).toEqual({ endpoint, allowed });
    }
  });

  it("requests live-update promotion and exposes its Android settings", () => {
    const nativeRoot = resolve(
      mobileRoot,
      "modules/rakazo-notifications/android/src/main/java/com/rakazo/notifications",
    );
    const service = readFileSync(resolve(nativeRoot, "RakazoNotificationService.kt"), "utf8");
    const module = readFileSync(resolve(nativeRoot, "RakazoNotificationsModule.kt"), "utf8");
    const allowlist = readFileSync(resolve(nativeRoot, "EndpointAllowlist.kt"), "utf8");
    expect(service).toContain("android.requestPromotedOngoing");
    expect(service).toContain("liveStatusIcon(shown.sender, avatarStyle)");
    expect(service).toContain('rpc(endpoint, token, spaceId, headers, "me"');
    expect(service).not.toContain("showStarting");
    expect(service).not.toContain("catch (_: IOException) {\n        stop()");
    expect(service).toContain("Expo push owns background completion and attention delivery");
    expect(service).toContain("isAllowedNotificationEndpoint(storage.endpoint)");
    expect(service).toContain("if (!isAllowedNotificationEndpoint(endpoint)) throw IOException");
    expect(module).toContain("android.settings.APP_NOTIFICATION_PROMOTION_SETTINGS");
    expect(module).not.toContain("settings.copy(liveConnection = false)");
    expect(module).toContain("RakazoNotificationService.clearSession(context)");
    expect(module).toContain("isAllowedNotificationEndpoint(endpoint)");
    expect(module).toContain("storage.spaceId = spaceId");
    expect(allowlist).toContain("isAllowedNotificationEndpoint");
    expect(allowlist).toContain('scheme == "https"');
    expect(allowlist).toContain("isLanOrLocalHost");
    expect(service).toContain('connection.setRequestProperty("x-rakazo-space-id", spaceId)');
    expect(service).toContain("storage.spaceId.isBlank()");
    expect(service).toContain("private fun prepareHistorySpace(");
    expect(service).toContain("knownCompleted.clear()");
    expect(service).toContain("questions.reset()");
    expect(service).toContain("SEEN_RUNS_SPACE_ID");
    expect(service).toContain(
      "getSharedPreferences(STATE_PREFERENCES, MODE_PRIVATE).edit().clear()",
    );
    expect(service).toContain("val generation = synchronized(sessionLock)");
    expect(service).toContain("ACTION_THREAD_CHANGED");
    expect(service).toContain(
      "private fun runIfCurrent(generation: Long, action: () -> Unit): Boolean",
    );
    expect(service).toContain("private fun stopIfCurrent(generation: Long)");
    expect(service).toContain("synchronized(sessionLock)");
    expect(service).toContain("working.filterNot(::isOpenThread)");
    expect(service).toContain("createConfigurationContext");
    expect(service).toContain("!run.notificationsEnabled || isOpenThread(run)");
    expect(service).toMatch(/waiting_input[\s\S]*questions\.fresh\(waiting, settings\)/);
    expect(service).toContain(
      "if (openThreadId != null) openThreadId == threadId else openBotId == botId",
    );
    expect(service).toContain("manager.notify(run.threadId.hashCode(), notification)");
    expect(service).toContain("THREAD_NOTIFICATION_IDS");
    expect(service).toContain("cancel(threadId.hashCode())");
    for (const request of [
      "        val avatarStyle = selectedAvatarStyle",
      "        val active = runs(",
      "        val recent = runs(",
      "          val reply = runCatching {",
    ]) {
      expect(service).toContain(`if (generation != sessionGeneration.get()) return\n${request}`);
    }
    expect(service).toContain("runCatching { context.startService(intent) }");
    expect(module).toContain('AsyncFunction("setOpenThread")');
    expect(service).toContain(
      "fun clearSession(context: Context) {\n      synchronized(sessionLock)",
    );
    expect(service).not.toContain("private fun postCompletion(");
    expect(service).toContain('"rakazo://group-thread?groupId=');
    expect(service).toMatch(/&spaceId=\$\{Uri\.encode\(run\.spaceId\)\}/);
    expect(service).toContain('putString("rakazo.spaceId", run.spaceId)');
    expect(service).toMatch(/&threadId=\$\{Uri\.encode\(run\.threadId\)\}/);
    expect(service).toContain('if (run.groupId != null) put("groupId", run.groupId)');
    expect(service).toContain('if (message.optString("runId") != run.runId) continue');
    expect(service).toContain('if (block.optString("kind") == "handoff") return null');
    expect(service).toContain("run?.threadId?.hashCode() ?: 0");
  });

  it("곁가지의 알림 링크에는 그 대화의 id가 있고, 옛 서버의 알림이면 넣지 않는다", () => {
    const push = readFileSync(
      resolve(
        mobileRoot,
        "modules/rakazo-notifications/android/src/main/java/com/rakazo/notifications/SenderPush.kt",
      ),
      "utf8",
    );
    expect(push).toContain('val sideThreadId = data.optString("sideThreadId")');
    expect(push).toMatch(
      /if \(sideThreadId\.isNotBlank\(\)\) "&sideThreadId=\$\{Uri\.encode\(sideThreadId\)\}" else ""/,
    );
    expect(push).toMatch(/&threadId=\$\{Uri\.encode\(threadId\)\}\$sideParam\$messageParam/);
  });

  it("방해 금지 시간이면 띄우기 전에 미루고, 서버의 묶음 푸시를 서버가 붙인 이름으로 알아본다", () => {
    const read = (path: string) =>
      readFileSync(
        resolve(mobileRoot, "modules/rakazo-notifications/android/src/main", path),
        "utf8",
      );
    const native = "java/com/rakazo/notifications";
    expect(read(`${native}/RakazoNotificationService.kt`)).toMatch(
      /private fun post\([^{]*\{\s+if \(!run[^\n]*\n\s+if \(quietNews\.hold\(run, hours\)\) return\n/,
    );
    const marker = /data\.optBoolean\("(\w+)"\)\) QuietNews/.exec(
      read(`${native}/SenderPush.kt`),
    )?.[1];
    const server = resolve(mobileRoot, "../../packages/adapters/src/notifications/expo-push.ts");
    expect(readFileSync(server, "utf8")).toContain(`{ ${marker}: true }`);
    expect(read("AndroidManifest.xml")).toMatch(
      /"\.QuietHoursEndJob"\s+android:exported="false"\s+android:permission="android\.permission\.BIND_JOB_SERVICE"/,
    );
  });

  it("지금 로그인으로 보낼 비밀번호가 없는 폰은 그렇다고 알리고, 개인 비서는 같은 이름으로 읽는다", () => {
    const phone = readFileSync(
      resolve(
        mobileRoot,
        "modules/rakazo-notifications/android/src/main/java/com/rakazo/notifications/PersonalMail.kt",
      ),
      "utf8",
    );
    const server = readFileSync(resolve(mobileRoot, "../../personal/src/server.ts"), "utf8");
    const [, header, value] =
      /!keeps\(context,endpoint,token\)\)c\.setRequestProperty\("([\w-]+)","(\w+)"\)/.exec(phone) ??
      [];
    expect(server).toContain(`req.headers["${header?.toLowerCase()}"] !== "${value}"`);
  });

  it("비서의 알림은 늘 떠 있는 연결 표시와 묶이지 않게 제 묶음 이름을 쓰고, 소리는 그대로 둔다", () => {
    const read = (name: string) =>
      readFileSync(
        resolve(
          mobileRoot,
          "modules/rakazo-notifications/android/src/main/java/com/rakazo/notifications",
          name,
        ),
        "utf8",
      );
    for (const [file, group] of [
      ["PersonalNotices.kt", "channel"],
      ["PersonalMail.kt", "TAG"],
    ] as const) {
      const posted = read(file).split("manager.notify(").slice(1);
      expect(posted, file).toHaveLength(1);
      const notice = posted[0]?.split(".build()")[0];
      expect(notice, file).toContain(`.setGroup(${group})`);
      expect(notice, file).not.toMatch(/withoutSound|setGroupAlertBehavior/);
    }
    // 표시에도 이름이 없으면 묶음 이름이 없는 다른 알림과 접힌다.
    expect(read("RakazoNotificationService.kt")).toMatch(/\.setGroup\("rakazo\.standby"\)/);
  });

  it("봇의 일이 바뀌었다는 신호는 이름이 서버와 같고, 쉬는 확인을 한 번 다시 시작한다", () => {
    const read = (name: string) =>
      readFileSync(
        resolve(
          mobileRoot,
          "modules/rakazo-notifications/android/src/main/java/com/rakazo/notifications",
          name,
        ),
        "utf8",
      );
    const notices = readFileSync(resolve(mobileRoot, "../../personal/src/notices.ts"), "utf8");
    const [, kind] = /Regex\("data: (\w+:)\(/.exec(read("RunNews.kt")) ?? [];
    expect(notices).toContain(`signals.push(["${kind}", mark])`);
    const service = read("RakazoNotificationService.kt");
    // 웹에 열려 있던 화면이 읽은 것으로 만든 질문도 받아야 알린다.
    expect(read("NotificationPolling.kt")).toContain('.put("readQuestions", true)');
    // 목록을 읽은 뒤에 부르면 읽는 사이에 온 신호를 잃는다.
    expect(service).toMatch(/mail\.runNews\.checking\(\)\n\s+val active = runs\(/);
    expect(service).toMatch(
      /runIfCurrent\(generation\) \{ if \(changed\) pollJob = scope\.launch \{ poll\(generation\) \} else stop\(\) \}/,
    );
  });

  it("shows live updates only for working runs and ties the pill to a real bot", () => {
    const service = readFileSync(
      resolve(
        mobileRoot,
        "modules/rakazo-notifications/android/src/main/java/com/rakazo/notifications/RakazoNotificationService.kt",
      ),
      "utf8",
    );
    expect(service).toContain(
      "val working = active.filter(::isWorking).filter { it.notificationsEnabled }",
    );
    expect(service).toMatch(
      /if \(visibleWorking\.isEmpty\(\)\) clearLive\(\) else \{[\s\S]*showLive\(visibleWorking, avatarStyle, copyContext\)/,
    );
    expect(service).toMatch(
      /private fun showLive\(active: List<RunRecord>[\s\S]*val primary = active\.first\(\)/,
    );
    expect(service).toContain('putString("rakazo.botId", run.botId)');
    expect(service).toMatch(/if \(working\.isEmpty\(\)\) \{[\s\S]*stop\(\)[\s\S]*return[\s\S]*\}/);
  });

  it("keeps markdown boundary checks portable to Android and preserves Unicode whitespace edges", () => {
    const service = readFileSync(
      resolve(
        mobileRoot,
        "modules/rakazo-notifications/android/src/main/java/com/rakazo/notifications/RakazoNotificationService.kt",
      ),
      "utf8",
    );

    // Desktop Java accepts (?U), so a JVM-only regex test would miss Android's
    // ICU parser failure. Keep the exact native source under the Android
    // contract test and exercise the equivalent boundary semantics here.
    const slash = String.fromCharCode(92);
    const quote = String.fromCharCode(34);
    const unicodeWhiteSpaceClass = `${slash}${slash}p{Z}${slash}${slash}u0009-${slash}${slash}u000D${slash}${slash}u0085`;
    expect(service).toContain(
      `private val NON_SPACE_AT_END = Regex(${quote}[^${unicodeWhiteSpaceClass}]${slash}${slash}z${quote})`,
    );
    expect(service).toContain(
      `private val NON_SPACE_AT_START = Regex(${quote}^[^${unicodeWhiteSpaceClass}]${quote})`,
    );
    expect(service).not.toMatch(/Regex\(\s*["']\(\?U\)/);

    const javascriptUnicodeWhiteSpaceClass = `${slash}p{Separator}${slash}u0009-${slash}u000D${slash}u0085`;
    const nonSpaceAtEnd = new RegExp(`[^${javascriptUnicodeWhiteSpaceClass}]$`, "u");
    const nonSpaceAtStart = new RegExp(`^[^${javascriptUnicodeWhiteSpaceClass}]`, "u");
    const unicodeWhiteSpace = [
      "\u0009",
      "\u000A",
      "\u000B",
      "\u000C",
      "\u000D",
      "\u0020",
      "\u0085",
      "\u00A0",
      "\u1680",
      "\u2000",
      "\u2001",
      "\u2002",
      "\u2003",
      "\u2004",
      "\u2005",
      "\u2006",
      "\u2007",
      "\u2008",
      "\u2009",
      "\u200A",
      "\u2028",
      "\u2029",
      "\u202F",
      "\u205F",
      "\u3000",
    ];

    for (const whitespace of unicodeWhiteSpace) {
      expect(nonSpaceAtEnd.test(`text${whitespace}`)).toBe(false);
      expect(nonSpaceAtStart.test(`${whitespace}text`)).toBe(false);
    }
    expect(nonSpaceAtEnd.test("text")).toBe(true);
    expect(nonSpaceAtStart.test("text")).toBe(true);
    // Zero-width space is not in Unicode White_Space and must remain content.
    expect(nonSpaceAtEnd.test("text\u200B")).toBe(true);
    expect(nonSpaceAtStart.test("\u200Btext")).toBe(true);
  });
});
