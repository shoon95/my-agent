// 안드로이드 15부터 글 칸은 어느 줄이든 앱 언어의 글꼴 높이보다 낮게 그리지 않는다. React Native는 그 높이를 모르고
// 칸을 재서, 한국어로 쓰면 한글이 없는 줄(빈 줄, 영어)이 늘수록 첫 줄이 칸 위로 밀려 잘린다. 잰 높이대로 그리게 한다.
const { AndroidConfig, withAndroidStyles } = require("expo/config-plugins");

function drawBlankLinesAsMeasured(styles) {
  return AndroidConfig.Styles.assignStylesValue(styles, {
    add: true,
    parent: AndroidConfig.Styles.getAppThemeGroup(),
    name: "android:useLocalePreferredLineHeightForMinimum",
    value: "false",
    targetApi: "35",
  });
}

function withAndroidBlankLines(config) {
  return withAndroidStyles(config, (cfg) => {
    cfg.modResults = drawBlankLinesAsMeasured(cfg.modResults);
    return cfg;
  });
}

module.exports = withAndroidBlankLines;
module.exports.drawBlankLinesAsMeasured = drawBlankLinesAsMeasured;
