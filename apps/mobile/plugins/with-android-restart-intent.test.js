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

it("이미 만들어 둔 안드로이드 폴더에서 다시 돌려도 한 번만 넣는다", () => {
  expect(addRestartIntent(result)).toBe(result);
});

it("MainActivity가 없으면 멈춘다", () => {
  expect(() => addRestartIntent("package app.example")).toThrow();
});
