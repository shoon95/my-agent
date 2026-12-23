import { t } from "@lingui/core/macro";
import { Alert } from "react-native";
import { hasUnsentSends } from "./thread-feedback";
import { unsentSendsRestored } from "./unsent-sends";

/** What is about to clear the queue of unsent messages. */
export type UnsentSendLossAction = "sign-out" | "server-switch" | "account-switch" | "sign-in";

/** Whether signing out now would delete messages that still wait, or might. */
export async function losesUnsentSends(): Promise<boolean> {
  // The persisted queue loads asynchronously at startup; reading the in-memory list
  // before that lands, or after it failed, would treat an unknown queue as empty.
  return !(await unsentSendsRestored()) || hasUnsentSends();
}

/**
 * Confirms an action that deletes this device's unsent messages. Resolves false when
 * messages wait and their owner keeps them, so the action must not run then.
 */
export async function confirmUnsentSendLoss(action: UnsentSendLossAction): Promise<boolean> {
  if (!(await losesUnsentSends())) return true;
  const { message, confirmLabel } = {
    "sign-out": {
      message: t`Signing out deletes unsent messages.`,
      confirmLabel: t`Sign out anyway`,
    },
    "sign-in": {
      message: t`Signing in deletes unsent messages.`,
      confirmLabel: t`Sign in anyway`,
    },
    "server-switch": {
      message: t`Switching servers deletes unsent messages.`,
      confirmLabel: t`Switch anyway`,
    },
    "account-switch": {
      message: t`Switching accounts deletes unsent messages.`,
      confirmLabel: t`Switch anyway`,
    },
  }[action];
  return new Promise((resolve) => {
    Alert.alert(t`Unsent messages`, message, [
      { text: t`Cancel`, style: "cancel", onPress: () => resolve(false) },
      { text: confirmLabel, style: "destructive", onPress: () => resolve(true) },
    ]);
  });
}
