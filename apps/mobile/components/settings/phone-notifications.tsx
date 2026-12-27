import { useLingui } from "@lingui/react/macro";
import { bestEffort } from "@rakazo/logging/best-effort";
import * as Notifications from "expo-notifications";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Platform, Text } from "react-native";
import { currentApiBase, selectedSpaceId } from "../../lib/api/api";
import { loadSessionToken } from "../../lib/api/session";
import { errorText } from "../../lib/api/user-error";
import { useThemedStyles } from "../../lib/native/native";
import type { LiveNotificationSettings } from "../../lib/notifications/live-notifications";
import {
  canPostPromotedNotifications,
  DEFAULT_LIVE_NOTIFICATION_SETTINGS,
  getLiveNotificationSettings,
  hasLiveUpdateSettings,
  openLiveNotificationSettings,
  openPromotedNotificationSettings,
  setLiveNotificationSettings,
} from "../../lib/notifications/live-notifications";
import { registerPushToken } from "../../lib/notifications/push";
import { createQueuedSave } from "../../lib/query/queued-save";
import type { useChatSettings } from "../../lib/settings/chat-settings";
import { createSettingsPageStyles } from "../../lib/settings/settings-page-styles";
import { SettingsGroup, SettingsRow, SettingsSwitch } from "./settings-group";

/** 이 폰에 뜨는 알림의 종류와 소리. */
export function PhoneNotifications({
  me,
  chatSave,
  chatSaveDisabled,
}: ReturnType<typeof useChatSettings>) {
  const { t } = useLingui();
  const styles = useThemedStyles(createSettingsPageStyles);
  const [notifications, setNotifications] = useState<LiveNotificationSettings>(
    DEFAULT_LIVE_NOTIFICATION_SETTINGS,
  );
  const [notificationsReady, setNotificationsReady] = useState(Platform.OS !== "android");
  const notificationQueue = useRef<ReturnType<
    typeof createQueuedSave<LiveNotificationSettings>
  > | null>(null);
  const [notificationPermission, setNotificationPermission] = useState<string | null>(null);
  const [notificationError, setNotificationError] = useState<string | null>(null);

  useEffect(() => {
    if (Platform.OS === "android") {
      void bestEffort(
        "read notification settings",
        getLiveNotificationSettings().then(setNotifications),
      ).finally(() => setNotificationsReady(true));
    }
  }, []);

  // Granting notifications in system settings leaves this screen mounted, so the
  // row would keep saying blocked until the app comes back to the foreground.
  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== "android") return;
      let active = true;
      const read = () => {
        void bestEffort(
          "read notification permission",
          Notifications.getPermissionsAsync().then((permission) => {
            if (active) setNotificationPermission(permission.status);
          }),
        );
      };
      read();
      const subscription = AppState.addEventListener("change", (state) => {
        if (state === "active") read();
      });
      return () => {
        active = false;
        subscription.remove();
      };
    }, []),
  );

  function updateNotifications(next: LiveNotificationSettings) {
    notificationQueue.current ??= createQueuedSave(notifications, {
      onChange: setNotifications,
      equals: (a, b) =>
        a.liveConnection === b.liveConnection &&
        a.messages === b.messages &&
        a.scheduledTasks === b.scheduledTasks &&
        a.needsAttention === b.needsAttention,
      save: async (settings) => {
        await setLiveNotificationSettings(
          settings,
          currentApiBase(),
          await loadSessionToken(),
          selectedSpaceId() ?? "",
        );
      },
      onSaved: async (settings) => {
        if (settings.liveConnection && !(await canPostPromotedNotifications())) {
          await openPromotedNotificationSettings();
        }
        await registerPushToken();
      },
      onError: (cause) => setNotificationError(errorText(cause, t`Could not update notifications`)),
    });
    setNotificationError(null);
    notificationQueue.current.update(next);
  }

  const soundSwitch =
    me?.chatPreferences?.notificationSounds === undefined ? null : (
      <SettingsSwitch
        label={t`Sound for alerts that need attention`}
        value={me.chatPreferences.notificationSounds}
        disabled={chatSaveDisabled}
        onChange={(notificationSounds) => chatSave.run({ notificationSounds })}
      />
    );

  return Platform.OS === "android" ? (
    <SettingsGroup label={t`This phone`}>
      {notificationPermission === "denied" ? (
        <SettingsRow
          accessibilityRole="button"
          detail={t`Android blocked notifications.`}
          onPress={() => void openLiveNotificationSettings()}
          title={t`Notifications`}
        />
      ) : null}
      <SettingsSwitch
        label={t`Live working status`}
        value={notifications.liveConnection}
        disabled={!notificationsReady}
        onChange={(liveConnection) =>
          void updateNotifications({ ...notifications, liveConnection })
        }
      />
      <SettingsSwitch
        label={t`Agent messages`}
        detail={t`Replies and completed work`}
        value={notifications.messages}
        disabled={!notificationsReady}
        onChange={(messages) => void updateNotifications({ ...notifications, messages })}
      />
      <SettingsSwitch
        label={t`Scheduled tasks`}
        value={notifications.scheduledTasks}
        disabled={!notificationsReady}
        onChange={(scheduledTasks) =>
          void updateNotifications({ ...notifications, scheduledTasks })
        }
      />
      <SettingsSwitch
        label={t`Needs attention`}
        detail={t`Questions, approvals, takeover`}
        value={notifications.needsAttention}
        disabled={!notificationsReady}
        onChange={(needsAttention) =>
          void updateNotifications({ ...notifications, needsAttention })
        }
      />
      {soundSwitch}
      {hasLiveUpdateSettings() ? (
        <SettingsRow
          accessibilityRole="button"
          onPress={() => void openPromotedNotificationSettings()}
          title={t`Live update settings`}
        />
      ) : null}
      <SettingsRow
        accessibilityRole="button"
        onPress={() => void openLiveNotificationSettings()}
        title={t`Notification settings`}
      />
      {notificationError ? <Text style={styles.error}>{notificationError}</Text> : null}
    </SettingsGroup>
  ) : soundSwitch ? (
    <SettingsGroup label={t`This phone`}>{soundSwitch}</SettingsGroup>
  ) : null;
}
