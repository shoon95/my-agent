import { useLingui } from "@lingui/react/macro";
import type { AccountChatPreferencesPatch } from "@rakazo/contracts";
import { Alert } from "react-native";
import { accountRpcQuery, queryClient, useSave } from "../query/query";
import { useScreenQuery } from "../query/screen-query";
import { ACCOUNT_SETTINGS } from "../query/settings-target";

/** 계정에 저장하는 대화와 알림 설정. */
export function useChatSettings() {
  const { t } = useLingui();
  const meRead = accountRpcQuery("me");
  const { data: me, isLoading } = useScreenQuery(meRead);
  const chatSave = useSave({
    target: ACCOUNT_SETTINGS,
    save: async (chatPreferences: AccountChatPreferencesPatch, send) => {
      queryClient.setQueryData(
        meRead.queryKey,
        await send("preferences/update", { chatPreferences }),
      );
    },
    stale: [meRead.queryKey],
    onFailed: () => Alert.alert(t`Could not save`),
  });
  return { me, chatSave, chatSaveDisabled: isLoading || chatSave.pending };
}
