import { useLingui } from "@lingui/react/macro";
import { Alert, StyleSheet, Text } from "react-native";
import { SettingsGroup, SettingsRow } from "../../../components/settings/settings-group";
import { SettingsScreen } from "../../../components/settings/settings-screen";
import { LoadFailure } from "../../../components/ui/load-failure";
import { LoadingIndicator } from "../../../components/ui/loading-indicator";
import { endSignedInDevices, listSignedInDevices } from "../../../lib/account/signed-in-devices";
import { errorText } from "../../../lib/api/user-error";
import { mobileTokens } from "../../../lib/appearance/appearance";
import { formatActivityRelativeTime } from "../../../lib/inbox/activity";
import { useThemedStyles } from "../../../lib/native/native";
import { accountQuery, useSave } from "../../../lib/query/query";
import { useScreenQuery } from "../../../lib/query/screen-query";
import { ACCOUNT_SETTINGS } from "../../../lib/query/settings-target";

/** Where the person is signed in, so a lost phone can be signed out without a new password. */
export default function SignedInDevices() {
  const { t } = useLingui();
  const styles = useThemedStyles(createStyles);
  const devicesRead = accountQuery("signedInDevices", listSignedInDevices);
  const devicesQuery = useScreenQuery(devicesRead);
  const devices = devicesQuery.data;
  const end = useSave({
    target: ACCOUNT_SETTINGS,
    stale: [devicesRead.queryKey],
    save: (sessionId: string | undefined) => endSignedInDevices(sessionId),
  });

  function confirm(title: string, sessionId?: string) {
    Alert.alert(title, undefined, [
      { text: t`Cancel`, style: "cancel" },
      { text: t`Sign out`, style: "destructive", onPress: () => end.run(sessionId) },
    ]);
  }

  return (
    <SettingsScreen contentContainerStyle={styles.content}>
      {devicesQuery.isPending ? <LoadingIndicator accessibilityLabel={t`Loading…`} /> : null}
      {devices ? (
        <SettingsGroup>
          {devices.map(({ sessionId, name, lastUsedAt, current }) => {
            const title = name ?? t`Unknown device`;
            return current ? (
              <SettingsRow key={sessionId} accessible detail={t`This device`} title={title} />
            ) : (
              <SettingsRow
                key={sessionId}
                accessibilityRole="button"
                accessibilityLabel={t`Sign out ${title}`}
                detail={t`Used ${formatActivityRelativeTime(lastUsedAt)}`}
                disabled={end.pending}
                dimmed={end.pending && (!end.input || end.input === sessionId)}
                onPress={() => confirm(t`Sign out ${title}?`, sessionId)}
                title={title}
                value={t`Sign out`}
              />
            );
          })}
        </SettingsGroup>
      ) : null}
      {devices && devices.length > 2 ? (
        <SettingsGroup>
          <SettingsRow
            accessibilityRole="button"
            destructive
            disabled={end.pending}
            onPress={() => confirm(t`Sign out of all other devices?`)}
            title={t`Sign out of all other devices`}
          />
        </SettingsGroup>
      ) : null}
      {end.error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {errorText(end.error, t`Could not sign out`)}
        </Text>
      ) : devicesQuery.error ? (
        <LoadFailure
          message={errorText(devicesQuery.error, t`Could not load`)}
          onRetry={() => void devicesQuery.refetch()}
        />
      ) : null}
    </SettingsScreen>
  );
}

function createStyles() {
  const tokens = mobileTokens();
  return StyleSheet.create({
    content: { gap: 16 },
    error: { color: tokens.destructive, fontSize: 15 },
  });
}
