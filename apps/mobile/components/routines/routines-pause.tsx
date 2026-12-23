import { useLingui } from "@lingui/react/macro";
import { addDaysLocal, localDateKey, localDateOfDay } from "@rakazo/core";
import { useIsFocused } from "expo-router";
import { Alert } from "react-native";
import { useSpaceChanges } from "../../lib/api/roster-signals";
import { errorText } from "../../lib/api/user-error";
import { rpcQuery, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { SettingsDateRow, settingsDateRowAvailable } from "../settings/settings-date-row";
import { SettingsGroup, SettingsSwitch } from "../settings/settings-group";

type Pause = { paused: boolean; until: string | null };

/** The person's pause of all their own routines; null until read, as from a server without it. */
export function useRoutinePause(): Pause | null {
  const { data, refetch } = useScreenQuery(rpcQuery("routines/getPause"));
  useSpaceChanges("routines", refetch, useIsFocused());
  return data ?? null;
}

/** Pauses all of the person's own routines, in every bot, until they resume or on a date. */
export function RoutinesPause({ pause }: { pause: Pause }) {
  const { t } = useLingui();
  const save = useSave({
    save: (next: Pause, send) => send("routines/setPause", next),
    stale: [rpcQuery("routines/getPause").queryKey],
    onFailed: (cause) => Alert.alert(t`Could not update routine`, errorText(cause, t`Try again.`)),
  });
  const { paused, until } = (save.pending && save.input) || pause;
  const tomorrow = localDateKey(addDaysLocal(new Date(), 1));
  const resumeOn = (day: string) =>
    save.run({ paused: true, until: localDateOfDay(day).toISOString() });
  return (
    <SettingsGroup label={paused ? t`Paused` : undefined}>
      <SettingsSwitch
        label={t`Pause all routines`}
        detail={t`Your routines in every bot stop. Times that pass and mail a bot gets meanwhile never start them.`}
        value={paused}
        disabled={save.pending}
        onChange={(on) => save.run({ paused: on, until: null })}
      />
      {paused && settingsDateRowAvailable() ? (
        <SettingsSwitch
          label={t`Resume on a date`}
          value={until !== null}
          disabled={save.pending}
          onChange={(on) => (on ? resumeOn(tomorrow) : save.run({ paused: true, until: null }))}
        />
      ) : null}
      {paused && until ? (
        <SettingsDateRow
          title={t`Date`}
          day={localDateKey(new Date(until))}
          minimumDay={tomorrow}
          onChange={resumeOn}
        />
      ) : null}
    </SettingsGroup>
  );
}
