// My Agent v19에서 수정한 Rakazo 파일입니다. 변경 내역은 저장소의 MIGRATION.md에 있습니다.
import { useLingui } from "@lingui/react/macro";
import type { Bot } from "@rakazo/contracts";
import { useRouter } from "expo-router";
import { leaveChatPrompt } from "../../lib/composer/chat-prompt";
import { presentMessageActionSheet } from "../../lib/messages/message-action-sheet";
import { useResolvedAppearance } from "../../lib/native/native";
import { accountRpcQuery, rpcQuery } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { NativeActionButton } from "../native/native-action-button";

/**
 * Opens a bot thread with a starter prompt in its composer, letting the user
 * pick a bot when the space has more than one.
 */
export function AskBotButton({
  prompt,
  label,
  botId,
  conversationMode,
  centered,
}: {
  prompt: string;
  label?: string;
  botId?: string;
  conversationMode?: "shared" | "private";
  /** 빈 화면처럼 가운데로 모인 자리에 둘 때 켠다. */
  centered?: boolean;
}) {
  const { t } = useLingui();
  const router = useRouter();
  const colorScheme = useResolvedAppearance();
  const botsQuery = useScreenQuery(rpcQuery("bots/list"), { onForeground: false });
  const meQuery = useScreenQuery(accountRpcQuery("me"), { onForeground: false });
  const userId = meQuery.data?.userId;
  const activeBots = (botsQuery.data ?? []).filter(
    (bot) =>
      !bot.archivedAt &&
      (botId === undefined || bot.id === botId) &&
      (conversationMode === undefined ||
        (conversationMode === "private"
          ? bot.conversationMode === "private"
          : bot.conversationMode !== "private")),
  );
  if (!userId || activeBots.length === 0) return null;

  function openBot(bot: Bot) {
    leaveChatPrompt(userId!, bot, prompt);
    router.push({ pathname: "/thread", params: { botId: bot.id } });
  }

  function handlePress() {
    if (activeBots.length === 1) {
      openBot(activeBots[0]!);
      return;
    }
    presentMessageActionSheet({
      title: t`Choose a bot`,
      cancel: t`Cancel`,
      more: t`More`,
      colorScheme,
      actions: activeBots.map((bot) => ({
        text: bot.name,
        onPress: () => openBot(bot),
      })),
    });
  }

  return (
    <NativeActionButton
      label={label ?? t`Ask a bot`}
      fill={false}
      prominence="secondary"
      style={centered ? { alignSelf: "center" } : undefined}
      onPress={handlePress}
    />
  );
}
