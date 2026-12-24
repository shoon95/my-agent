import { expect, it } from "vitest";
import { addRestartIntent } from "./with-android-restart-intent.js";

const activity = `package app.example

class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(null)
  }
}
`;
const result = addRestartIntent(activity);
const between = (start, end) => result.split(start)[1]?.split(end)[0] ?? "";

it("MainActivity 바로 안에 넣고 중괄호 짝이 맞는다", () => {
  expect(result).toContain("class MainActivity : ReactActivity() {\n  // @generated begin");
  expect(result.split("{").length).toBe(result.split("}").length);
});

it("Expo가 버릴 intent만 시작 intent로 바꾸고 공유와 FCM 알림을 다시 읽힌 뒤 넘긴다", () => {
  const [opened, passed] = between("override fun onNewIntent", "\n  }\n").split("\n    }\n");
  const steps = [
    "if (reactDelegate == null) {",
    "if (restartIntent == null) reactActivityDelegate.reactHost?.addBeforeDestroyListener(forgetRestartIntent)",
    "restartIntent = intent",
    "setIntent(intent)",
    "SharingReactActivityLifecycleListener(this).onCreate(this, null)",
    "ExpoNotificationLifecycleListener().onCreate(this, null)",
  ];
  const at = steps.map((step) => opened.indexOf(step));
  expect(at).not.toContain(-1);
  expect(at).toEqual([...at].sort((a, b) => a - b));
  expect(passed?.trim()).toBe("super.onNewIntent(intent)");
});

it("한 번 연 것은 JS만 다시 시작하거나 화면을 다시 만들기 전에 모두 지운다", () => {
  expect(between("val forgetRestartIntent: () -> Unit = {", "\n  }\n").trim()).toBe(
    "restartIntent?.setAction(android.content.Intent.ACTION_MAIN)?.setData(null)?.replaceExtras(null as android.os.Bundle?)",
  );
  const destroyed = between("override fun onDestroy", "\n  }\n");
  expect(destroyed).toContain("    forgetRestartIntent()\n");
  expect(destroyed).toContain("removeBeforeDestroyListener(forgetRestartIntent)");
  expect(destroyed).toContain("super.onDestroy()");
});

it("화면을 되살리기 전에, 아직 기다리는 공유가 없으면 예전 공유를 아이콘으로 연 것과 같게 바꾼다", () => {
  expect(
    between("override fun onCreate(savedInstanceState: Bundle?) {", "super.onCreate("),
  ).toMatch(/^\n.*begin.*\n {4}reopenWaitingShare\(savedInstanceState\)\n.*end.*\n {4}$/);
  expect(between("override fun onSaveInstanceState(", "\n  }\n").split("\n    ").slice(1)).toEqual([
    "super.onSaveInstanceState(outState)",
    'outState.putParcelable("waitingShare", expo.modules.sharing.SharingSingleton.intent)',
  ]);
  const reopen = between(
    "private fun reopenWaitingShare(saved: android.os.Bundle?) {\n",
    "\n  }\n",
  );
  expect(reopen.split("\n").map((line) => line.trim())).toEqual([
    "val fromRecents = intent.flags and android.content.Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0",
    "if (saved == null && !fromRecents) return",
    '@Suppress("DEPRECATION")',
    'val waiting = saved?.getParcelable<android.content.Intent>("waitingShare")',
    "if (waiting != null) setIntent(waiting)",
    "else if (intent.action?.startsWith(android.content.Intent.ACTION_SEND) == true)",
    "setIntent(android.content.Intent(android.content.Intent.ACTION_MAIN))",
  ]);
});

it("이미 만들어 둔 안드로이드 폴더에서 다시 돌려도 한 번만 넣는다", () => {
  expect(addRestartIntent(result)).toBe(result);
});

it("MainActivity가 없으면 멈춘다", () => {
  expect(() => addRestartIntent("package app.example")).toThrow();
});
