import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const cover = "modules/rakazo-screen-cover";
const swift = read(`${cover}/ios/RakazoScreenCoverModule.swift`);
const kotlin = read(
  `${cover}/android/src/main/java/com/rakazo/screencover/RakazoScreenCoverModule.kt`,
);

it("아이폰 설치 파일에도 들어가고, 앱이 찾는 이름과 같다", () => {
  const { platforms, apple } = JSON.parse(read(`${cover}/expo-module.config.json`));
  expect(platforms).toEqual(["android", "apple"]);
  expect(swift).toContain(`public class ${apple.modules[0]}: Module`);
  expect(read(`${cover}/ios/RakazoScreenCover.podspec`)).toContain("'RakazoScreenCover'");
  expect(swift).toContain('Name("RakazoScreenCover")');
  expect(read("components/lock/above-lock.ios.tsx")).toContain('("RakazoScreenCover")');
});

it("앱이 부르는 것이 안드로이드와 같다", () => {
  const calls = (source: string) =>
    [...source.matchAll(/\b((?:Async)?Function|Constant)\("(\w+)"\)/g)]
      .map((m) => m.slice(1))
      .sort();
  expect(calls(swift)).toEqual(calls(kotlin));
  expect(calls(swift)).toHaveLength(5);
});

it("지난 시간은 사용자가 바꿀 수 없고 폰이 잠든 동안에도 가는 시계로 잰다", () => {
  expect(swift).toContain("OSAllocatedUnfairLock<ContinuousClock.Instant?>");
  expect(swift).toContain("$0.duration(to: .now) / .milliseconds(1)");
  expect(swift).not.toMatch(/\bDate\(|SuspendingClock|systemUptime/);
});

it("앱 전환 화면이 뜨는 순간 가리되, 화면에서 사라졌을 때만 떠난 것으로 본다", () => {
  expect(swift).toMatch(
    /willResignActiveNotification, object: nil, queue: nil\s+\) \{ \[weak self\] _ in\s+if self\?\.enabled == true \{ Cover\.show\(\) \}\s+\}/,
  );
  expect(swift).toMatch(/OnAppEntersBackground \{[^}]+\{ return \}\s+self\.leave\(\)\s+\}/);
});

it("앱이 답하기 전에는 돌아와도 걷지 않는다", () => {
  expect(swift).toContain("OnAppEntersForeground { if self.held { Cover.show() } }");
  expect(swift).toContain(
    "OnAppBecomesActive { if self.held { Cover.show() } else { Cover.hide() } }",
  );
  expect(swift).toMatch(/AsyncFunction\("cover"\) \{\s+self\.held = true\s+Cover\.show\(\)/);
});

it("여는 사이에 앱을 다시 떠났으면 걷지 않고, 그때 떠난 것으로 센다", () => {
  expect(swift).toMatch(
    /if self\.enabled && state == \.background \{\s+self\.leftAt\.withLock \{ \$0 = \.now \}\s+return\s+\}\s+self\.held = false/,
  );
  expect(swift).toContain("if !self.enabled || state == .active { Cover.hide() }");
});

it("잠금을 켜는 사이에 앱을 떠났으면 그때라도 가리고, 떠난 것으로 센다", () => {
  expect(swift).toMatch(
    /"setEnabled"\) \{ \(enabled: Bool\) in\s+self\.enabled = enabled[\s\S]+?if enabled && state != \.active \{ Cover\.show\(\) \}\s+if enabled && state == \.background \{ self\.leave\(\) \}\s+\}\.runOnQueue\(\.main\)/,
  );
  expect(swift).toMatch(
    /func leave\(\) \{\s+leftAt\.withLock \{ \$0 = \$0 \?\? \.now \}\s+held = true\s+Cover\.show\(\)\s+\}/,
  );
});

it("걸려 온 통화도 잠금 화면과 같은 창 안에서 그 위에 그린다", () => {
  const ios = read("components/lock/above-lock.ios.tsx");
  expect(ios).toMatch(/<ScreenCover[^>]+>\s+\{children\}\s+\{calls\}\s+<\/ScreenCover>/);
  expect(ios).toMatch(
    /if \(isClosed\(useAppLock\(\)\)\) return <View style=\{StyleSheet\.absoluteFill\}>/,
  );
  expect(read("components/calls/IncomingCall.tsx")).toContain("<CallWindow>");
});

it("모든 창과 키보드보다 위에 뜨고, 앱이 창을 띄우는 자리는 빼앗지 않는다", () => {
  expect(swift).toContain("windowLevel = UIWindow.Level(.greatestFiniteMagnitude)");
  expect(swift).toContain("isHidden = false");
  expect(swift).not.toMatch(/makeKey/);
});

it("잠금 화면은 가림막 창 안에 그린다", () => {
  expect(read("components/lock/lock-window.tsx")).toContain("<AboveLock calls={children}>");
  expect(swift).toContain(
    "if superview == nil { Cover.remove(screen) } else { Cover.put(screen) }",
  );
  // 창을 나중에 만들어도 이미 떠 있던 잠금 화면을 옮겨 온다.
  expect(swift).toMatch(/window = cover\s+if let screen \{ put\(screen\) \}/);
});

it("가림막 창 안에서도 React Native 버튼이 눌린다", () => {
  const touches = /NSClassFromString\("(\w+)"\)[^\n]+\s+[^\n]+NSSelectorFromString\("(\w+:)"\)/;
  const [, name, attach] = touches.exec(swift)!;
  // React Native가 이름을 바꾸면 버튼이 소리 없이 눌리지 않게 된다.
  const header = readFileSync(
    createRequire(import.meta.url)
      .resolve("react-native/package.json")
      .replace("package.json", `React/Fabric/${name}.h`),
    "utf8",
  );
  expect(header).toContain(`@interface ${name} : UIGestureRecognizer`);
  expect(header).toContain(`- (void)${attach}(UIView *)view;`);
});

it("받은 전화를 앱이 아직 가져가지 않은 동안에는 잠금을 풀라고 먼저 묻지 않는다", () => {
  const calls = read("modules/rakazo-notifications/ios/RakazoIncomingCalls.swift");
  expect(calls).toContain('Function("hasPendingAnswer")');
  expect(calls).toMatch(/var pending: [^{]+\{\s+didSet \{[^}]+\["action"\] == "answer" \}/);
});
