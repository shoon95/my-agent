// 폰의 건강 기록(걸음, 수면)을 읽겠다고 적는다. 스토어는 이 권한을 따로 심사하므로 개인용 빌드에만 쓴다.
// 안드로이드는 무엇에 쓰는지 보여 주는 화면이 있는 앱에만 허락해 준다.
const { AndroidConfig, withAndroidManifest } = require("expo/config-plugins");

const PERMISSIONS = [
  "android.permission.health.READ_STEPS",
  "android.permission.health.READ_SLEEP",
];
const USE = "com.rakazo.phonedata.HealthUseActivity";

function addHealthRecords(manifest) {
  AndroidConfig.Permissions.ensurePermissions(manifest, PERMISSIONS);
  const application = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
  application.activity = (application.activity ?? []).filter((a) => a.$["android:name"] !== USE);
  application.activity.push({
    $: {
      "android:name": USE,
      "android:exported": "true",
      "android:permission": "android.permission.START_VIEW_PERMISSION_USAGE",
      "android:theme": "@android:style/Theme.DeviceDefault.Light.Dialog",
    },
    "intent-filter": [
      {
        action: [{ $: { "android:name": "android.intent.action.VIEW_PERMISSION_USAGE" } }],
        category: [{ $: { "android:name": "android.intent.category.HEALTH_PERMISSIONS" } }],
      },
    ],
  });
  return manifest;
}

module.exports = (config) =>
  withAndroidManifest(config, (mod) => {
    mod.modResults = addHealthRecords(mod.modResults);
    return mod;
  });
module.exports.addHealthRecords = addHealthRecords;
