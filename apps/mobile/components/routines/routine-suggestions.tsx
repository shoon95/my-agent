import { useLingui } from "@lingui/react/macro";
import { formatCron } from "@rakazo/core";
import { cronLabels } from "@rakazo/i18n/cron";
import { useState } from "react";
import { useUiLocale } from "../../lib/i18n/i18n";
import type { RoutineSuggestion } from "../../lib/routines/routine-suggestions";
import { routineSuggestions } from "../../lib/routines/routine-suggestions";
import { SettingsGroup, SettingsRow } from "../settings/settings-group";

/** Routines to start from. Picking one creates nothing: it only fills in the form. */
export function RoutineSuggestions({
  collapsed,
  onPick,
}: {
  /** Starts as one row that opens the list, where a form follows. */
  collapsed?: boolean;
  onPick: (suggestion: RoutineSuggestion) => void;
}) {
  const { t } = useLingui();
  const labels = cronLabels(useUiLocale());
  const [open, setOpen] = useState(!collapsed);
  const title = t`Start from a suggestion`;
  return (
    <SettingsGroup label={collapsed ? undefined : title}>
      {collapsed ? (
        <SettingsRow
          key="toggle"
          title={title}
          chevron={open ? "down" : "right"}
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen(!open)}
        />
      ) : null}
      {open
        ? routineSuggestions().map((suggestion) => (
            <SettingsRow
              key={suggestion.id}
              title={suggestion.name}
              detail={[formatCron(suggestion.cron, labels), suggestion.uses]
                .filter(Boolean)
                .join(", ")}
              onPress={() => onPick(suggestion)}
            />
          ))
        : null}
    </SettingsGroup>
  );
}
