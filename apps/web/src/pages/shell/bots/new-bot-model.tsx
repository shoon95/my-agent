import { botModelState } from "@rakazo/core";
import { localizeModelEntry } from "@rakazo/i18n/model-provider";
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { spaceQueries, useQueryUserId, useSpaceQueries } from "../../../lib/query/query";
import { useMemberLimits } from "../../../lib/spaces/space-policy";
import { ChatModelPicker } from "../chat/chat-model-picker";
import { SettingsCard } from "./bot-settings-sections";

/**
 * The model a new bot starts on, already set to the Space's default. Hidden while there is nothing
 * to choose: the models have not loaded, none is connected, or the Space runs every bot on one.
 */
export function NewBotModel({
  spaceId,
  modelKey,
  onChange,
  disabled,
}: {
  spaceId: string | null;
  /** "" follows the Space's default. */
  modelKey: string;
  onChange: (key: string) => void;
  disabled: boolean;
}) {
  const bound = useSpaceQueries();
  const userId = useQueryUserId();
  const queries = spaceId ? spaceQueries(userId, spaceId) : bound;
  const credentials = useQuery(queries.models.credentials.queryOptions()).data;
  const catalog = useQuery(queries.models.list.queryOptions()).data;
  const me = useQuery(queries.me.queryOptions()).data;
  const locked = Boolean(useMemberLimits(spaceId).model);
  const state =
    me && catalog && credentials
      ? botModelState({
          credentials,
          catalog: catalog.map(localizeModelEntry),
          me,
          modelKey,
        })
      : null;
  // Nothing is left to choose from, so an earlier pick goes with the row that would undo it.
  const pickLost = Boolean(modelKey && (locked || state?.nothingConnected));
  useEffect(() => {
    if (pickLost) onChange("");
  }, [pickLost, onChange]);
  if (!state || locked || state.nothingConnected) return null;
  return (
    <SettingsCard>
      <ChatModelPicker
        choices={state.choices}
        value={state.shownKey}
        onChange={(key) => onChange(state.savedModelKey(key))}
        disabled={disabled}
      />
    </SettingsCard>
  );
}
