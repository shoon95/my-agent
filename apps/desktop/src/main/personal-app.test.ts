import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { personalBuild, personalHelperPlist } from "../../scripts/personal-app.js";
import { desktopMessages, shownName, startDesktopLocale, t } from "./i18n.js";

const config = personalBuild();
const root = path.resolve(import.meta.dirname, "../..");
const packageJson = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
  productName: string;
  build: { appId: string; mac: { extendInfo: Record<string, string> } };
};

afterEach(() => {
  vi.unstubAllEnvs();
  startDesktopLocale(null, "en");
});

describe("모아로 만든 맥 앱", () => {
  it("보이는 이름만 바꾸고, 로그인과 권한을 찾는 이름은 그대로 둔다", () => {
    // 파일 이름은 영문이어야 맥에서 켜지고, 보이는 이름은 따로 넣는다.
    expect(config.productName).toBe("Moa");
    expect(config.mac.extendInfo.LSHasLocalizedDisplayName).toBe(true);
    for (const folder of ["ko.lproj", "en.lproj"]) {
      const from = `assets/personal/${folder}`;
      expect(config.mac.extraResources).toContainEqual({ from, to: folder });
      const names = readFileSync(path.join(root, from, "InfoPlist.strings"), "utf8");
      expect(names).toContain('"CFBundleDisplayName" = "모아";');
      expect(names).toContain('"CFBundleName" = "모아";');
    }
    // 자료 폴더와 키체인 항목은 package.json의 productName을, 맥 권한은 appId를 따른다.
    expect(packageJson.productName).toBe("Rakazo");
    expect(config.appId).toBe("dev.rakazo.desktop");
    expect(config.extraMetadata).not.toHaveProperty("productName");
    expect(config.protocols).toEqual([{ name: "모아", schemes: ["rakazo"] }]);
  });

  it("맥이 띄우는 허용 창에 원래 이름이 남지 않는다", () => {
    expect(JSON.stringify(config.mac.extendInfo)).not.toContain("Rakazo");
    for (const helper of ["speech", "mac-apps"]) {
      const plist = personalHelperPlist(
        readFileSync(path.join(root, "native", helper, "Info.plist"), "utf8"),
      );
      expect(plist).not.toContain("Rakazo");
      expect(plist).toContain(`<string>dev.rakazo.desktop.${helper}</string>`);
    }
  });

  it("메뉴와 안내의 이름을 바꾸고, 원본 서비스 이름은 그대로 둔다", () => {
    startDesktopLocale("ko", "ko");
    expect(t("Open Rakazo")).toBe("Rakazo 열기");

    vi.stubEnv("EXPO_PUBLIC_MOA", "1");
    expect(t("Open Rakazo")).toBe("모아 열기");
    expect(t("Quit {name}", { name: shownName("Rakazo") })).toBe("모아 종료");
    expect(desktopMessages()["Welcome to Rakazo"]).toBe("모아에 오신 것을 환영합니다");
    expect(desktopMessages().Rakazo).toBe("모아");
    expect(t("Can’t reach Rakazo Cloud")).toBe("Rakazo Cloud에 연결할 수 없습니다");

    // 허락받는 창에는 실제 값이 그대로 보인다.
    expect(t("Allow {name}?", { name: "Rakazo@example.com" })).toBe("Allow Rakazo@example.com?");

    startDesktopLocale("en", "en");
    expect(t("Open Rakazo")).toBe("Open 모아");
    expect(desktopMessages()["Welcome to Rakazo"]).toBe("Welcome to 모아");
  });
});
