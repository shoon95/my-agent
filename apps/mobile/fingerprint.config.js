// 폰에 깔린 앱이 새 화면을 돌릴 수 있는지 가르는 지문이다. 같으면 새로 깔지 않고 화면만 받는다.
// 네이티브 패키지는 버전이 아니라 파일로 비교한다. 우리가 고친 패키지는 버전이 그대로다.
/** @type {import('expo/fingerprint').Config} */
module.exports = {
  nativeModuleSourceType: "files",
  configPluginSourceType: "files",
  // 앱을 만들면 패키지 안에 생기는 결과물. 기본 목록은 android/build만 뺀다. Sentry처럼 그 아래 모듈이
  // 더 있는 패키지까지 빼지 않으면, 앱을 만든 폴더와 새로 꺼낸 폴더의 지문이 달라 새 화면을 못 받는다.
  ignorePaths: ["**/android/*/build/**/*", "**/android/*/.cxx/**/*"],
};
