import { t } from "@lingui/core/macro";
import { dateLocaleForUi } from "../i18n/i18n";

export const temporaryChatTitle = () => t`Temporary chat`;

/**
 * 임시 대화마다 "~까지". 나눈 말을 보이지 않으므로 언제까지인지로 가른다. 본 대화의 줄과 상한일 때의
 * 목록이 같은 글을 쓴다. 한 봇에 같은 분에 연 것이 둘 이상이면 초까지 보인다.
 */
export function temporaryChatEnds(
  chats: readonly { id: string; botName?: string; temporaryUntil?: string }[],
): Map<string, string> {
  const open = chats.filter((chat) => chat.temporaryUntil);
  const until = (chat: (typeof open)[number], second?: "2-digit") => {
    const end = new Date(chat.temporaryUntil!).toLocaleString(dateLocaleForUi(), {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      second,
    });
    return t`until ${end}`;
  };
  return new Map(
    open.map((chat) => {
      const text = until(chat);
      const same = open.filter((one) => one.botName === chat.botName && until(one) === text);
      return [chat.id, same.length > 1 ? until(chat, "2-digit") : text];
    }),
  );
}
