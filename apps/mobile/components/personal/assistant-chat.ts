import { useRouter } from "expo-router";
import { useMainBot } from "../../lib/bots/main-bot";
import { leaveChatPrompt } from "../../lib/composer/chat-prompt";

/**
 * 내 비서의 대화를 여는 함수. 글을 주면 입력 칸에 채우고 보내지는 않는다. 아직 모르거나 비서가 없으면 없다.
 * `mine`은 개인 메일 같은 내 자료를 묻는 말이다. 여럿이 쓰는 공간의 비서는 읽지 못하므로 없다.
 * 개인 자료에서 온 글(`personal`)은 혼자 쓰는 공간의 비서일 때만 옮긴다. 아직 모르면 대화만 연다.
 */
export function useAssistantChat(mine = false) {
  const router = useRouter();
  const { me, spaces, main: bot } = useMainBot();
  if (!me || !bot) return undefined;
  const alone = () =>
    spaces.data?.spaces.some((space) => space.id === bot.spaceId && !space.shared);
  if (mine && !alone()) return undefined;
  return (prompt?: string, personal = false) => {
    if (prompt && (!personal || alone())) leaveChatPrompt(me.userId, bot, prompt);
    const { id: botId, spaceId, name } = bot;
    router.push({ pathname: "/thread", params: { botId, spaceId, name } });
  };
}
