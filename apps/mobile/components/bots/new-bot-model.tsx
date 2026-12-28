import { useLingui } from "@lingui/react/macro";
import { memberLimits } from "@rakazo/contracts";
import { botModelState, MODEL_SEARCH_THRESHOLD } from "@rakazo/core";
import { localizeModelEntry } from "@rakazo/i18n/model-provider";
import { useEffect } from "react";
import { View } from "react-native";
import { rpcQuery } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { SettingsGroup } from "../settings/settings-group";
import { MenuPicker } from "../ui/menu-picker";

/** What the model list hands back for the Space's default, which an empty route param would lose. */
export const NEW_BOT_DEFAULT_MODEL = "default";

/**
 * The model a new bot starts on, already set to the Space's default. Hidden while there is nothing
 * to choose: the models have not loaded, none is connected, or the Space runs every bot on one.
 */
export function NewBotModel({
  spaceId,
  modelKey,
  onChange,
  onOpenList,
  disabled,
}: {
  spaceId: string | undefined;
  /** "" follows the Space's default. */
  modelKey: string;
  onChange: (key: string) => void;
  /** Opens the searchable list, for more models than a menu holds. */
  onOpenList: (shownKey: string) => void;
  disabled: boolean;
}) {
  const { t } = useLingui();
  const me = useScreenQuery(rpcQuery("me", undefined, spaceId)).data;
  const catalog = useScreenQuery(rpcQuery("models/list", undefined, spaceId)).data;
  const credentials = useScreenQuery(rpcQuery("models/credentials", undefined, spaceId)).data;
  const locked = memberLimits(
    useScreenQuery(rpcQuery("spacePolicy/get", undefined, spaceId)).data,
  ).model;
  // Read each render, so model names follow a change of language.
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
    <View style={{ marginTop: 16 }}>
      <SettingsGroup>
        <MenuPicker
          choices={state.choices}
          label={t`Model`}
          onChange={(key) => onChange(state.savedModelKey(key))}
          onPress={
            state.choices.length > MODEL_SEARCH_THRESHOLD
              ? () => onOpenList(state.shownKey)
              : undefined
          }
          value={state.shownKey}
          disabled={disabled}
        />
      </SettingsGroup>
    </View>
  );
}
