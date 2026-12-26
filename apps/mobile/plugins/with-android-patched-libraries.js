// 안드로이드 빌드는 라이브러리 폴더의 자리를 적어 두고, 앱의 package.json이 바뀔 때만 다시 찾는다.
// pnpm은 패치가 바뀌면 고친 라이브러리를 새 폴더에 두지만 package.json은 그대로라, 앱을 만든 적이 있는
// 폴더에서는 고치기 전 라이브러리로 앱이 만들어지고 아무 말도 나오지 않는다. 그래서 패치의 해시가 적힌
// pnpm-lock.yaml이 바뀌어도 다시 찾게 한다.
const { withSettingsGradle } = require("expo/config-plugins");

const LINK = "ex.autolinkLibrariesFromCommand(expoAutolinking.rnConfigCommand";
const APP = 'settings.layout.rootDirectory.dir("..")';
const WATCHED = `${APP}.asFile, ${APP}.files("package.json", "react-native.config.js", "../../pnpm-lock.yaml")`;

function watchPatches(settings) {
  if (settings.includes(WATCHED)) return settings;
  if (!settings.includes(`${LINK})`)) {
    throw new Error("with-android-patched-libraries: settings.gradle has no autolinking call.");
  }
  return settings.replace(`${LINK})`, `${LINK}, ${WATCHED})`);
}

function withAndroidPatchedLibraries(config) {
  return withSettingsGradle(config, (cfg) => {
    cfg.modResults.contents = watchPatches(cfg.modResults.contents);
    return cfg;
  });
}

module.exports = withAndroidPatchedLibraries;
module.exports.watchPatches = watchPatches;
