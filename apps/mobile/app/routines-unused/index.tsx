import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Alert, View } from "react-native";
import { NativeActionButton } from "../../components/native/native-action-button";
import { NativeSymbol } from "../../components/native/native-symbol";
import { SettingsGroup, SettingsRow } from "../../components/settings/settings-group";
import { SettingsScreen } from "../../components/settings/settings-screen";
import { EmptyState } from "../../components/ui/empty-state";
import { LoadFailure } from "../../components/ui/load-failure";
import { LoadingIndicator } from "../../components/ui/loading-indicator";
import { useSideInsets } from "../../lib/layout/side-insets";
import { deviceTimeZone, unusedRoutineDetail } from "../../lib/routines/routine";
import {
  loadBotRoutines,
  removeUnusedRoutines,
  useBotRoutines,
} from "../../lib/routines/routine-store";

/** The bot's routines the server lists as unused, to delete several at once. */
export default function UnusedRoutines() {
  const { t } = useLingui();
  const sideInsets = useSideInsets();
  const { botId = "" } = useLocalSearchParams<{ botId?: string }>();
  const { routines, error } = useBotRoutines(botId);
  const [picked, setPicked] = useState<string[]>([]);
  const [deleting, setDeleting] = useState(false);
  const rows = routines?.flatMap((routine) =>
    routine.unused ? [{ ...routine, unused: routine.unused }] : [],
  );
  const chosen = rows?.filter(({ id }) => picked.includes(id)) ?? [];
  const count = chosen.length;
  const allChosen = count === rows?.length;

  async function remove() {
    setDeleting(true);
    const left = await removeUnusedRoutines(botId, chosen);
    setDeleting(false);
    if (!left.length) return;
    Alert.alert(
      t`${plural(left.length, { one: "Could not delete # routine", other: "Could not delete # routines" })}`,
      left
        .map(({ name, why }) => (why === "changed" ? t`${name}: turned on or changed since` : name))
        .join("\n"),
    );
  }

  function confirmDelete() {
    const names = chosen.map(({ name }) => name).join("\n");
    Alert.alert(
      t`${plural(count, { one: "Delete # routine?", other: "Delete # routines?" })}`,
      `${names}\n\n${t`You can't see their run history after this.`}`,
      [
        { text: t`Cancel`, style: "cancel" },
        { text: t`Delete`, style: "destructive", onPress: () => void remove() },
      ],
    );
  }

  return (
    <SettingsScreen
      footer={
        rows?.length ? (
          <View style={sideInsets}>
            <View style={{ paddingHorizontal: 16, paddingVertical: 12 }}>
              <NativeActionButton
                label={t`Delete ${count}`}
                prominence="destructive"
                disabled={!count}
                busy={deleting}
                onPress={confirmDelete}
              />
            </View>
          </View>
        ) : null
      }
    >
      {rows?.length ? (
        <>
          {rows.length > 1 ? (
            <SettingsGroup>
              <SettingsRow
                tinted
                title={allChosen ? t`Deselect all` : t`Select all`}
                disabled={deleting}
                onPress={() => setPicked(allChosen ? [] : rows.map(({ id }) => id))}
              />
            </SettingsGroup>
          ) : null}
          <SettingsGroup>
            {rows.map((routine) => {
              const checked = picked.includes(routine.id);
              return (
                <SettingsRow
                  key={routine.id}
                  title={routine.name}
                  detail={unusedRoutineDetail(routine, routine.unused, deviceTimeZone())}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked, disabled: deleting }}
                  disabled={deleting}
                  onPress={() =>
                    setPicked((ids) =>
                      checked ? ids.filter((id) => id !== routine.id) : [...ids, routine.id],
                    )
                  }
                  trailing={
                    checked ? <NativeSymbol ios="checkmark" android="checkmark" size={16} /> : null
                  }
                />
              );
            })}
          </SettingsGroup>
        </>
      ) : rows ? (
        <EmptyState message={t`No routines to clean up`} />
      ) : error ? (
        <LoadFailure
          message={t`Could not load routines`}
          actionLabel={t`Try again`}
          centered
          onRetry={() => void loadBotRoutines(botId)}
        />
      ) : (
        <LoadingIndicator />
      )}
    </SettingsScreen>
  );
}
