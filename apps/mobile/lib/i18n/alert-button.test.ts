import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type * as ReactNative from "react-native";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { localizeAlertButton } from "./alert-button";
import { resetI18nForTests } from "./i18n";

/** React Native의 실제 알림 창 코드. 폰에 넘기는 값만 가로챈다. */
function realAlert(OS: "android" | "ios") {
  const file = createRequire(import.meta.url).resolve("react-native/Libraries/Alert/Alert.js");
  // Flow의 `?string`은 TypeScript가 모르는 글이라 떼어 낸다. 나머지 타입은 함께 지워진다.
  const source = readFileSync(file, "utf8").replace(/(: |<)\?(?=[\w(])/g, "$1");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const show = vi.fn();
  const native: Record<string, unknown> = {
    "../Utilities/Platform": { OS },
    "../NativeModules/specs/NativeDialogManagerAndroid": {
      getConstants: () => ({ buttonClicked: "clicked", dismissed: "dismissed", buttonPositive: 1 }),
      showAlert: show,
    },
    "./RCTAlertManager": { alertWithArgs: show },
  };
  const module = { exports: {} as { default: typeof ReactNative.Alert } };
  new Function("module", "exports", "require", outputText)(
    module,
    module.exports,
    (path: string) => ({
      __esModule: true,
      default: native[path],
      ...(native[path] as object),
    }),
  );
  return { Alert: module.exports.default, show };
}

afterEach(() => resetI18nForTests());

describe("단추를 정하지 않은 알림 창", () => {
  it("React Native는 앱 언어와 상관없이 안드로이드에서 OK로 보인다", () => {
    resetI18nForTests("ko");
    const { Alert, show } = realAlert("android");
    Alert.alert("시작과 종료를 다른 시각으로 골라 주세요.");
    expect(show.mock.lastCall?.[0]).toMatchObject({ buttonPositive: "OK", cancelable: false });
  });

  it("앱 언어의 확인 단추를 보이고, 나중에 언어를 바꾸면 따라 바뀐다", () => {
    const { Alert, show } = realAlert("android");
    localizeAlertButton({ Alert });
    for (const [locale, label] of [
      ["ko", "확인"],
      ["es", "Aceptar"],
      ["en", "OK"],
    ] as const) {
      resetI18nForTests(locale);
      Alert.alert("제목", "설명");
      expect(show.mock.lastCall?.[0]).toEqual({
        title: "제목",
        message: "설명",
        cancelable: false,
        buttonPositive: label,
      });
    }
  });

  it("아이폰에서는 기본 단추처럼 닫기 단추로 넘긴다", () => {
    resetI18nForTests("ko");
    const { Alert, show } = realAlert("ios");
    localizeAlertButton({ Alert });
    Alert.alert("제목");
    expect(show.mock.lastCall?.[0]).toMatchObject({
      buttons: [{ 0: "확인" }],
      cancelButtonKey: "0",
    });
  });

  it("단추를 정한 창과 닫힐 때 할 일은 그대로 둔다", () => {
    resetI18nForTests("ko");
    const { Alert, show } = realAlert("android");
    localizeAlertButton({ Alert });
    const onPress = vi.fn();
    Alert.alert("지울까요?", undefined, [{ text: "취소" }, { text: "지우기", onPress }]);
    expect(show.mock.lastCall?.[0]).toEqual({
      title: "지울까요?",
      message: "",
      cancelable: false,
      buttonNegative: "취소",
      buttonPositive: "지우기",
    });
    show.mock.lastCall?.[2]("clicked", 1);
    expect(onPress).toHaveBeenCalledOnce();

    const onDismiss = vi.fn();
    Alert.alert("알림", undefined, undefined, { cancelable: true, onDismiss });
    expect(show.mock.lastCall?.[0]).toMatchObject({ cancelable: true, buttonPositive: "확인" });
    show.mock.lastCall?.[2]("dismissed");
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it("화면을 그리기 전에 건다", () => {
    const layout = readFileSync(resolve(import.meta.dirname, "../../app/_layout.tsx"), "utf8");
    expect(layout).toMatch(/^localizeAlertButton\(\);$/m);
  });
});
