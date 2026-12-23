import { useLingui } from "@lingui/react/macro";
import { Alert } from "react-native";
import { BotAvatar } from "../../../components/bots/bot-avatar";
import {
  SettingsFooter,
  SettingsGroup,
  SettingsRow,
} from "../../../components/settings/settings-group";
import { SettingsScreen } from "../../../components/settings/settings-screen";
import { LoadFailure } from "../../../components/ui/load-failure";
import { LoadingIndicator } from "../../../components/ui/loading-indicator";
import { Checkmark } from "../../../components/ui/row-accessories";
import { errorText } from "../../../lib/api/user-error";
import { useMainBot } from "../../../lib/bots/main-bot";
import { useRunningMailReviews } from "../../../lib/integrations/mail-reviews";
import { accountRpcQuery, queryClient, useSave } from "../../../lib/query/query";
import { ACCOUNT_SETTINGS } from "../../../lib/query/settings-target";

export default function MainBotSettings() {
  const { t } = useLingui();
  const { me, main, spaces: query } = useMainBot();
  const { running } = useRunningMailReviews();
  const meKey = accountRpcQuery("me").queryKey;
  const save = useSave({
    target: ACCOUNT_SETTINGS,
    save: async (mainBotId: string, send) => {
      // The answer is the account as saved, so the choice stays if the read after it fails.
      queryClient.setQueryData(meKey, await send("preferences/update", { mainBotId }));
    },
    stale: [meKey],
    onFailed: () => Alert.alert(t`Could not save`),
  });
  const chosen = save.pending ? save.input : main?.id;
  const intro = chosen
    ? t`This bot looks after your mail and schedule.`
    : me?.mainBotId
      ? t`Your assistant can't be shown here. Choosing a bot replaces it.`
      : t`Choose a bot to look after your mail and schedule, in a Space only you use.`;
  const spaces = query.data?.spaces.filter((space) => space.bots.length > 0);
  const elsewhere = running.filter((bot) => bot.id !== chosen);
  if (!spaces)
    return (
      <SettingsScreen>
        {query.error ? (
          <LoadFailure message={errorText(query.error)} onRetry={() => void query.refetch()} />
        ) : (
          <LoadingIndicator />
        )}
      </SettingsScreen>
    );
  return (
    <SettingsScreen>
      <SettingsFooter>
        {[
          intro,
          ...elsewhere.map(({ name }) => t`${name} still runs your mail and schedule check.`),
        ].join("\n")}
      </SettingsFooter>
      {spaces.map((space) => (
        <SettingsGroup
          key={space.id}
          label={spaces.length > 1 ? space.name : undefined}
          footer={
            space.shared
              ? t`Other people in this Space may see these chats, and bots here can't use your mail and schedule.`
              : undefined
          }
        >
          {space.bots.map((bot) => (
            <SettingsRow
              key={bot.id}
              title={bot.name}
              leading={
                <BotAvatar
                  color={bot.color}
                  avatarSet={bot.avatarSet}
                  identity={bot.id}
                  size={28}
                  status={bot.status}
                />
              }
              accessibilityRole="radio"
              accessibilityState={{ checked: bot.id === chosen, disabled: save.pending }}
              dimmed={save.pending}
              disabled={save.pending}
              onPress={() => {
                // Chief is checked before any choice; tapping it keeps it through a new name.
                if (bot.id !== me?.mainBotId) save.run(bot.id);
              }}
              trailing={bot.id === chosen ? <Checkmark /> : null}
            />
          ))}
        </SettingsGroup>
      ))}
    </SettingsScreen>
  );
}
