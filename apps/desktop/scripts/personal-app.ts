import { readFileSync } from "node:fs";

// 이 Mac에서 쓸 "모아" 앱(`pnpm pack:personal`)을 만드는 설정. 애플 개발자 계정 없이 만든다.

const NAME = "모아";
/**
 * 앱 파일과 그 안의 실행 파일 이름. 한글로 두면 electron-builder가 파일 이름에는 풀어 쓴 한글(NFD)을,
 * CFBundleName에는 모아 쓴 한글(NFC)을 넣어, 맥에서 켜자마자 꺼진다. 보이는 이름은
 * `assets/personal`의 InfoPlist.strings가 "모아"로 바꾼다.
 */
const FILE_NAME = "Moa";

/** 맥이 권한을 물을 때 보여 주는 말. 앱과 그 안의 맥 도우미가 함께 쓴다. */
const PROMPTS = {
  NSMicrophoneUsageDescription: "말로 입력하거나 봇과 통화할 때 마이크를 써요.",
  NSSpeechRecognitionUsageDescription: "말로 입력하거나 봇과 통화할 때 말을 글로 바꿔요.",
  NSCalendarsFullAccessUsageDescription: "고른 캘린더의 일정을 봇이 읽고 추가할 수 있어요.",
  NSCalendarsUsageDescription: "고른 캘린더의 일정을 봇이 읽고 추가할 수 있어요.",
  NSRemindersFullAccessUsageDescription:
    "고른 목록의 미리 알림을 봇이 읽고 추가하고 완료로 바꿀 수 있어요.",
  NSRemindersUsageDescription: "고른 목록의 미리 알림을 봇이 읽고 추가하고 완료로 바꿀 수 있어요.",
  NSContactsUsageDescription: "봇이 연락처에서 사람을 찾을 수 있어요.",
  NSAppleEventsUsageDescription: "허락한 일을 할 때만 봇이 이 Mac의 앱을 써요.",
  NSLocationUsageDescription: "허락할 때만 봇에게 내 위치를 알려 줘요.",
  NSLocationWhenInUseUsageDescription: "허락할 때만 봇에게 내 위치를 알려 줘요.",
};

type Build = {
  appId: string;
  extraMetadata: Record<string, string>;
  protocols: { name: string; schemes: string[] }[];
  mac: {
    extendInfo: Record<string, string>;
    extraResources: { from: string; to: string }[];
  };
};

/**
 * package.json의 설정에서 맥에 보이는 이름만 바꾼다.
 *
 * package.json의 `productName`과 `appId`는 그대로 둔다. Electron은 앞의 이름으로 자료 폴더
 * (`Application Support/Rakazo`)와 키체인 항목을 찾고, 맥은 뒤의 식별자로 권한과 알림 설정을
 * 기억한다. 둘 중 하나라도 바꾸면 로그인과 설정이 처음으로 돌아간다.
 */
export function personalBuild() {
  const { build } = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { build: Build };
  return {
    ...build,
    productName: FILE_NAME,
    publish: null,
    protocols: build.protocols.map((protocol) => ({ ...protocol, name: NAME })),
    mac: {
      ...build.mac,
      identity: "-",
      notarize: false,
      icon: "assets/icon-macos.png",
      target: [{ target: "dir", arch: "arm64" }],
      extendInfo: {
        ...build.mac.extendInfo,
        ...PROMPTS,
        // 파인더와 스포트라이트가 파일 이름 대신 InfoPlist.strings의 이름을 보여 주게 한다.
        LSHasLocalizedDisplayName: true,
        // 업데이트 주소는 원본 앱의 것이라, 켜 두면 원본 앱을 받으려 한다.
        LSEnvironment: { RAKAZO_DISABLE_AUTO_UPDATE: "1" },
      },
      // 스페인어와 폴란드어 허용 창 문구에는 원래 이름이 들어 있다.
      extraResources: [
        ...build.mac.extraResources.filter(({ to }) => !to.endsWith(".lproj")),
        ...["ko.lproj", "en.lproj"].map((to) => ({ from: `assets/personal/${to}`, to })),
      ],
    },
  };
}

/** 맥 도우미의 Info.plist에서 이름과 안내만 바꾼다. 식별자는 권한을 기억하는 열쇠라 그대로 둔다. */
export function personalHelperPlist(plist: string): string {
  return Object.entries({ CFBundleName: NAME, ...PROMPTS }).reduce(
    (text, [key, value]) =>
      text.replace(new RegExp(`(<key>${key}</key>\\s*<string>)[^<]*`), `$1${value}`),
    plist,
  );
}
