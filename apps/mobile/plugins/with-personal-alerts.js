const { withAndroidManifest } = require("expo/config-plugins");
module.exports = (config) =>
  withAndroidManifest(config, (mod) => {
    const manifest = mod.modResults.manifest;
    const application = manifest.application[0];
    const name = "com.rakazo.notifications.AssistantAlerts";
    application.service = (application.service ?? []).filter((s) => s.$["android:name"] !== name);
    application.service.push({
      $: {
        "android:name": name,
        "android:label": "모아 · 선택한 앱 알림",
        "android:permission": "android.permission.BIND_NOTIFICATION_LISTENER_SERVICE",
        "android:exported": "false",
      },
      "intent-filter": [
        {
          action: [
            { $: { "android:name": "android.service.notification.NotificationListenerService" } },
          ],
        },
      ],
    });
    manifest.queries ??= [{}];
    (manifest.queries[0].intent ??= []).push({
      action: [{ $: { "android:name": "android.intent.action.MAIN" } }],
      category: [{ $: { "android:name": "android.intent.category.LAUNCHER" } }],
    });
    return mod;
  });
