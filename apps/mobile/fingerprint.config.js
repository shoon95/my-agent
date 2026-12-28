// 폰에 깔린 앱이 새 화면을 돌릴 수 있는지 가르는 지문이다. 같으면 새로 깔지 않고 화면만 받는다.
// 네이티브 패키지는 버전이 아니라 파일로 비교한다. 우리가 고친 패키지는 버전이 그대로다.
/** @type {import('expo/fingerprint').Config} */
module.exports = {
  nativeModuleSourceType: "files",
  configPluginSourceType: "files",
};
