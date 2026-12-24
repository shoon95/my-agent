import { useLingui } from "@lingui/react/macro";
import { typeScale } from "@rakazo/ui-tokens";
import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { errorText } from "../../lib/api/user-error";
import { hangUp, useCallSession } from "../../lib/calls/call-session";
import { unlockApp } from "../../lib/lock/app-lock";
import { useLockedSignOut, useUnlockPrompt } from "../../lib/lock/lock-screen";
import type { AppLock } from "../../lib/lock/lock-state";
import { ABOVE_LOCK } from "../../lib/lock/lock-state";
import { useMobileTokens } from "../../lib/native/native";
import { NativeActionButton } from "../native/native-action-button";
import { AppMark } from "../ui/app-mark";
import { AboveLock } from "./above-lock";

/** `children`은 잠금 화면 위에 뜨는 걸려 온 통화다. */
export function LockWindow({ lock, children }: { lock: AppLock; children: ReactNode }) {
  return (
    <AboveLock calls={children}>
      <LockScreen lock={lock} />
    </AboveLock>
  );
}

function LockScreen({ lock }: { lock: AppLock }) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const call = useCallSession();
  const signOut = useLockedSignOut();
  const { leaving } = signOut;
  useUnlockPrompt(leaving !== null);

  const muted = [styles.detail, { color: tokens.mutedForeground }];
  const problem = lock.state === "locked" ? lock.problem : undefined;
  return (
    <View nativeID={ABOVE_LOCK} style={[styles.screen, { backgroundColor: tokens.background }]}>
      <AppMark />
      <Text accessibilityRole="header" style={[styles.title, { color: tokens.foreground }]}>
        {leaving ? t`Sign out?` : t`Locked`}
      </Text>
      {call ? (
        <NativeActionButton label={t`Hang up`} prominence="destructive" onPress={hangUp} />
      ) : null}
      {leaving ? (
        <>
          <Text style={muted}>
            {t`This also turns off app lock. Sign in again to see your conversations.`}
          </Text>
          {leaving.losesUnsent ? (
            <Text style={muted}>{t`Signing out deletes unsent messages.`}</Text>
          ) : null}
          {leaving.error ? (
            <Text accessibilityRole="alert" style={[styles.detail, { color: tokens.destructive }]}>
              {errorText(leaving.error, t`Could not sign out`)}
            </Text>
          ) : null}
          <NativeActionButton
            label={t`Sign out`}
            prominence="destructive"
            busy={leaving.busy}
            onPress={() => void signOut.confirm()}
          />
          <NativeActionButton
            label={t`Cancel`}
            prominence="quiet"
            style={{ alignSelf: "center" }}
            disabled={leaving.busy}
            onPress={signOut.cancel}
          />
        </>
      ) : (
        <>
          {problem ? (
            <Text accessibilityRole="alert" style={muted}>
              {problem === "noScreenLock"
                ? t`This phone has no screen lock, so the app can't open. Turn one on in the phone's settings, or sign out.`
                : t`Couldn't unlock. Try again.`}
            </Text>
          ) : null}
          <NativeActionButton label={t`Unlock`} onPress={() => void unlockApp()} />
          <NativeActionButton
            label={t`Sign out`}
            prominence="quiet"
            style={{ alignSelf: "center" }}
            onPress={() => void signOut.ask()}
          />
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: "center", justifyContent: "center", gap: 24, padding: 32 },
  title: { ...typeScale.headline, textAlign: "center" },
  detail: { ...typeScale.secondary, textAlign: "center" },
});
