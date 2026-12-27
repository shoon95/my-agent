import { useRouter } from "expo-router";
import { useMainBot } from "../../lib/bots/main-bot";
import { leaveChatPrompt } from "../../lib/composer/chat-prompt";

/**
 * 내 비서의 대화를 여는 함수. 글을 주면 입력 칸에 채우고 보내지는 않는다. 아직 모르거나 비서가 없으면 없다.
 * 개인 자료에서 온 글은 여럿이 쓰는 공간의 비서라면 옮기지 않는다.
 */
export function useAssistantChat() {
  const router = useRouter();
  const { me, spaces, main: bot } = useMainBot();
  if (!me || !bot) return undefined;
  return (prompt?: string, personal = false) => {
    const shared = spaces.data?.spaces.some((space) => space.id === bot.spaceId && space.shared);
    if (prompt && !(personal && shared)) leaveChatPrompt(me.userId, bot, prompt);
    const { id: botId, spaceId, name } = bot;
    router.push({ pathname: "/thread", params: { botId, spaceId, name } });
  };
}
