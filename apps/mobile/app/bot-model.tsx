import { useLingui } from "@lingui/react/macro";
import { botModelState } from "@rakazo/core";
import { localizeModelEntry } from "@rakazo/i18n/model-provider";
import { useLocalSearchParams, useRouter } from "expo-router";
import { NEW_BOT_DEFAULT_MODEL } from "../components/bots/new-bot-model";
import { ModelPickerList } from "../components/models/model-picker-list";
import { errorText } from "../lib/api/user-error";
import { connectableCliChoices, connectableCliHref } from "../lib/models/model-connection-request";
import { rpcQuery } from "../lib/query/query";
import { useScreenQuery } from "../lib/query/screen-query";

export default function BotModelScreen() {
  const { t } = useLingui();
  const router = useRouter();
  // Without a bot, the model is for the one being made on the New bot screen, in `spaceId`.
  const {
    botId,
    spaceId,
    value = "",
  } = useLocalSearchParams<{ botId?: string; spaceId?: string; value?: string }>();
  // A model missing from the connections is named from the selected Space's default.
  const me = useScreenQuery(rpcQuery("me", undefined, spaceId));
  const catalog = useScreenQuery(rpcQuery("models/list", undefined, spaceId));
  const credentials = useScreenQuery(rpcQuery("models/credentials", undefined, spaceId));
  // Read each render, so model names follow a change of language.
  const state =
    me.data && catalog.data && credentials.data
      ? botModelState({
          credentials: credentials.data,
          catalog: catalog.data.map(localizeModelEntry),
          me: me.data,
          modelKey: value,
        })
      : null;
  const choices = state?.choices ?? null;
  const connectChoices = botId ? connectableCliChoices(state?.connectableCliProviders) : [];
  const failure = me.error ?? catalog.error ?? credentials.error;
  const error = failure && !choices ? errorText(failure, t`Could not load model settings`) : null;

  return (
    <ModelPickerList
      latestOnly
      choices={choices}
      connectChoices={connectChoices}
      // A bot that follows the Space default shows the default's model checked.
      selectedKey={state?.shownKey ?? value}
      error={error}
      onSelect={(item) => {
        const href = connectableCliHref(item, {
          needsModel: me.data?.needsModel || me.data?.starterCredits,
          credentialCount: credentials.data?.length ?? 0,
        });
        if (href) {
          router.push(href);
          return;
        }
        if (botId)
          router.dismissTo({ pathname: "/bot-settings", params: { botId, model: item.key } });
        else {
          const model = state?.savedModelKey(item.key) || NEW_BOT_DEFAULT_MODEL;
          router.dismissTo({ pathname: "/new-bot", params: { spaceId, model } });
        }
      }}
    />
  );
}
