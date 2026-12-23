import { useFocusEffect } from "expo-router";
import { useCallback, useEffect } from "react";
import { isAppVisible, subscribeAppVisible } from "../platform/app-foreground";
import { setOpenNotificationThread } from "./live-notifications";

/**
 * Tells the notification poller which thread is open while it is focused and the app is in the
 * foreground and unlocked, and marks it read on return from the background or the app lock.
 */
export function useOpenNotificationThread({
  botId,
  threadId,
  navigation,
  markReadIfVisible,
}: {
  botId?: string;
  threadId?: string;
  navigation: { isFocused(): boolean };
  markReadIfVisible: () => void;
}) {
  // Kept apart from the screen's other focus work: its callbacks change with every streamed
  // message, and each re-run would close and reopen the thread, restarting the Android
  // notification poller.
  useFocusEffect(
    useCallback(() => {
      if (isAppVisible() && threadId) {
        void setOpenNotificationThread({ botId, threadId }).catch(() => undefined);
      }
      return () => {
        void setOpenNotificationThread(null).catch(() => undefined);
      };
    }, [botId, threadId]),
  );

  useEffect(() => {
    return subscribeAppVisible((visible) => {
      if (visible) {
        if (!navigation.isFocused() || !threadId) return;
        void setOpenNotificationThread({ botId, threadId }).catch(() => undefined);
        markReadIfVisible();
        return;
      }
      void setOpenNotificationThread(null).catch(() => undefined);
    });
  }, [botId, markReadIfVisible, navigation, threadId]);
}
