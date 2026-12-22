import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { Routine } from "@rakazo/contracts";
import { routineNeedsOneShotArm } from "@rakazo/core";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { HeaderHeightContext } from "expo-router/react-navigation";
import { useState } from "react";
import { Alert, ScrollView, StyleSheet, View } from "react-native";
import { GlassIconButton } from "../components/native/glass-icon-button";
import { RoutineList } from "../components/routines/routine-list";
import { RoutineSuggestions } from "../components/routines/routine-suggestions";
import { RoutinesPause, useRoutinePause } from "../components/routines/routines-pause";
import { useStackedSettings } from "../components/settings/settings-group";
import { EmptyState } from "../components/ui/empty-state";
import { LoadFailure } from "../components/ui/load-failure";
import { LoadingIndicator } from "../components/ui/loading-indicator";
import { errorText } from "../lib/api/user-error";
import { useHeaderHeightIfAny, useTopBarInset } from "../lib/layout/floating-header";
import { useSideInsets } from "../lib/layout/side-insets";
import { native, useThemedStyles } from "../lib/native/native";
import { iosAtLeast } from "../lib/native/native-controls";
import { deviceTimeZone } from "../lib/routines/routine";
import {
  loadBotRoutines,
  removeBotRoutine,
  setRoutineActive,
  useBotRoutines,
} from "../lib/routines/routine-store";

export default function Routines() {
  const sideInsets = useSideInsets();
  const { t } = useLingui();
  const router = useRouter();
  const styles = useThemedStyles(createStyles);
  const { botId = "", name } = useLocalSearchParams<{ botId?: string; name?: string }>();
  const { routines, error } = useBotRoutines(botId);
  const pause = useRoutinePause();
  const headerHeight = useHeaderHeightIfAny();
  const barInset = useTopBarInset();
  const stacked = useStackedSettings();
  const [deleting, setDeleting] = useState(false);

  async function remove(routine: Routine) {
    setDeleting(true);
    try {
      await removeBotRoutine(botId, routine.id);
    } catch (cause) {
      Alert.alert(t`Could not delete routine`, errorText(cause, t`Try again.`));
    } finally {
      setDeleting(false);
    }
  }

  function confirmDelete(routine: Routine) {
    if (deleting) return;
    Alert.alert(
      routine.name.trim() ? t`Delete "${ph({ name: routine.name })}"?` : t`Delete this routine?`,
      t`This permanently deletes the routine and its run history.`,
      [
        { text: t`Cancel`, style: "cancel" },
        { text: t`Delete`, style: "destructive", onPress: () => void remove(routine) },
      ],
    );
  }

  const open = (routine: Routine, params?: { newTime: string }) =>
    router.push({
      pathname: "/routine",
      params: { botId, botName: name, routineId: routine.id, origin: "profile", ...params },
    });
  const newRoutine = { botId, botName: name, origin: "profile" };
  const create = () => router.push({ pathname: "/routine", params: newRoutine });
  const header = (
    <Stack.Screen
      options={
        iosAtLeast(26)
          ? {
              unstable_headerRightItems: () => [
                {
                  type: "button" as const,
                  label: t`New routine`,
                  icon: { type: "sfSymbol" as const, name: "plus" },
                  onPress: create,
                },
              ],
            }
          : {
              headerRight: () => (
                <GlassIconButton
                  accessibilityLabel={t`New routine`}
                  ios="plus"
                  android="add"
                  onPress={create}
                />
              ),
            }
      }
    />
  );

  const content = routines?.length ? (
    <RoutineList
      routines={routines}
      timeZone={deviceTimeZone()}
      canDelete={!deleting}
      onOpen={(routine) => open(routine)}
      onToggle={(routine, active) =>
        // Only its editor can take the new time, and only its owner gets the editor.
        active && routine.editable !== false && routineNeedsOneShotArm(routine, routine.crons)
          ? open(routine, { newTime: "1" })
          : setRoutineActive(botId, routine, active, (cause) =>
              Alert.alert(t`Could not update routine`, errorText(cause, t`Try again.`)),
            )
      }
      onDelete={confirmDelete}
      onCleanUp={() => router.push({ pathname: "/routines-unused", params: { botId } })}
    />
  ) : routines ? (
    <ScrollView
      style={[styles.screen, sideInsets]}
      contentContainerStyle={[styles.starters, stacked && styles.compactStarters]}
      contentInsetAdjustmentBehavior="automatic"
    >
      <EmptyState
        message={t`Ask this Bot in chat to set up a routine.`}
        action={{
          label: t`New routine`,
          variant: "text",
          prominence: "secondary",
          onPress: create,
        }}
      />
      <RoutineSuggestions
        onPick={({ id }) =>
          router.push({ pathname: "/routine", params: { ...newRoutine, suggestion: id } })
        }
      />
    </ScrollView>
  ) : (
    <View style={[styles.empty, sideInsets]}>
      {error ? (
        <LoadFailure
          message={t`Could not load routines`}
          actionLabel={t`Try again`}
          centered
          onRetry={() => void loadBotRoutines(botId)}
        />
      ) : (
        <LoadingIndicator />
      )}
    </View>
  );
  // Fixed above the list, so a pause in effect stays in sight; with little height or large text it
  // scrolls in its half. The list then starts below it, not below the header.
  const showPause = pause !== null && (pause.paused || Boolean(routines?.length));
  return (
    <View style={styles.screen}>
      {header}
      {showPause ? (
        <ScrollView
          style={[styles.pause, sideInsets]}
          contentContainerStyle={{
            paddingTop: barInset + 16,
            paddingBottom: 8,
            paddingHorizontal: stacked ? 8 : 16,
          }}
        >
          <RoutinesPause pause={pause} />
        </ScrollView>
      ) : null}
      <HeaderHeightContext.Provider value={showPause ? 0 : headerHeight}>
        {content}
      </HeaderHeightContext.Provider>
    </View>
  );
}

function createStyles() {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: native.groupedPage },
    pause: { flexGrow: 0, maxHeight: "50%" },
    starters: { flexGrow: 1, paddingHorizontal: 16, paddingBottom: 32 },
    compactStarters: { paddingHorizontal: 8 },
    empty: {
      flex: 1,
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: 32,
      backgroundColor: native.groupedPage,
    },
  });
}
