import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, it } from "vitest";
import { ABOVE_LOCK } from "./lock-state";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const kotlin = read(
  "modules/rakazo-screen-cover/android/src/main/java/com/rakazo/screencover/RakazoScreenCoverModule.kt",
);

it("지난 시간은 사용자가 바꿀 수 있는 시계로 재지 않는다", () => {
  expect(kotlin).toContain("SystemClock.elapsedRealtime()");
  expect(kotlin).not.toContain("currentTimeMillis");
});

it("안드로이드 13부터는 최근 앱 화면만 가려 사용자의 화면 캡처를 막지 않는다", () => {
  expect(kotlin).toMatch(
    /TIRAMISU\) \{\s+activity\.setRecentsScreenshotEnabled\(!enabled\)\s+\} else if \(enabled\)/,
  );
});

it("권한 창이 떠 있을 때가 아니라 화면에서 사라졌을 때 떠난 것으로 본다", () => {
  expect(kotlin).toMatch(
    /onActivityStopped\([^}]+if \(left === current\(\) && enabled\) leave\(\)/,
  );
  expect(kotlin).toMatch(/fun leave\(\) \{\s+leftAt = leftAt \?: now\(\)\s+cover\(\)/);
  expect(kotlin).toContain("onActivityPaused(paused: Activity) = Unit");
});

it("켜는 사이에 앱을 떠났으면 그때라도 가리고, 떠난 것으로 센다", () => {
  expect(kotlin).toMatch(
    /"setEnabled"\)[^}]+leftAt = null[^}]+if \(next && !onScreen\(\)\) leave\(\)\s+\}\.runOnQueue/,
  );
});

it("떠날 때 미리 숨겨, 돌아오는 첫 순간에 열려 있던 창이 그려지지 않는다", () => {
  expect(kotlin).toMatch(/fun leave\(\)[^}]+cover\(\)[^}]+hideWindows\(\)/);
});

it("잠금 위에 뜰 창의 표시 이름이 앱과 폰에서 같다", () => {
  expect(kotlin).toContain(`const val ABOVE_LOCK = "${ABOVE_LOCK}"`);
  expect(kotlin).toContain("ReactFindViewUtil.findView(window, ABOVE_LOCK)");
});

it.each([
  "components/lock/lock-window.tsx",
  "components/calls/IncomingCall.tsx",
  "components/ui/app-error-boundary.tsx",
])("%s의 창은 잠긴 동안에도 보인다", (path) => {
  expect(read(path)).toMatch(/<View\s+nativeID=\{ABOVE_LOCK\}\s+style=\{\[styles\.screen/);
});

it("잠긴 동안에는 프레임마다, 그리기 직전에 한 번 더 창을 숨긴다", () => {
  expect(kotlin).toMatch(/fun doFrame[^}]+hideWindows\(\)[^}]+addOnPreDrawListener\(this\)/);
  expect(kotlin).toMatch(/fun onPreDraw[^}]+if \(covered\) hideWindows\(\)/);
});

it("잠긴 동안 닫힌 창은 풀 때 치워, 빈 막이 앱을 막지 않는다", () => {
  expect(kotlin).toMatch(
    /if \(modalIn\(window\)\?\.childCount == 0\) remove\(window\)\s+else window\.visibility = View\.VISIBLE/,
  );
  // React Native가 숨은 창을 닫지 않고 내용만 빼는 동안에만 필요하다. 바뀌면 `modalIn`을 쓰는 곳을 다시 본다.
  const modal = readFileSync(
    createRequire(import.meta.url)
      .resolve("react-native/package.json")
      .replace(
        "package.json",
        "ReactAndroid/src/main/java/com/facebook/react/views/modal/ReactModalHostView.kt",
      ),
    "utf8",
  );
  expect(modal).toContain("if (nonNullDialog.isShowing) {");
  expect(modal).toContain("(dialogRootViewGroup.parent as? ViewGroup)?.removeViewAt(0)");
  expect(modal).toMatch(/FrameLayout\(context\)\.apply \{\s+addView\(dialogRootViewGroup\)/);
});

it("잠긴 채 앱을 다시 불러오면 숨겨 둔 창도 치운다", () => {
  expect(kotlin).toMatch(
    /OnDestroy \{[^}]+main\.post \{[^}]+closeHiddenAlerts\(\)\s+hidden\.filter \{ modalIn\(it\) != null \}\.forEach\(::remove\)/,
  );
});

it("잠긴 동안 온 알림은 앱이 앞에 있어도 버리지 않는다", () => {
  const push = read(
    "modules/rakazo-notifications/android/src/main/java/com/rakazo/notifications/SenderPush.kt",
  );
  expect(push).toMatch(/fun inForeground[^}]+if \(RakazoScreenCoverModule\.covered\) return false/);
});
