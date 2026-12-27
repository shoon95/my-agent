import { useRouter } from "expo-router";
import { useMainBot } from "../../lib/bots/main-bot";
import { leaveChatPrompt } from "../../lib/composer/chat-prompt";

/** 내 비서의 대화를 여는 함수. 글을 주면 입력 칸에 채우고 보내지는 않는다. 아직 모르거나 비서가 없으면 없다. */
export function useAssistantChat() {
  const router = useRouter();
  const { me, spaces, main } = useMainBot();
  const bots = spaces.data?.spaces.flatMap((space) => space.bots) ?? [];
  // 고르지 않았어도 봇이 하나뿐이면 그 봇이다.
  const bot = main ?? (me && !me.mainBotId && bots.length === 1 ? bots[0] : undefined);
  if (!me || !bot) return undefined;
  return (prompt?: string) => {
    if (prompt) leaveChatPrompt(me.userId, bot, prompt);
    const { id: botId, spaceId, name } = bot;
    router.push({ pathname: "/thread", params: { botId, spaceId, name } });
  };
}
