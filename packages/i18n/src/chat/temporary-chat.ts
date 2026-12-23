import { t } from "@lingui/core/macro";

export const temporaryChatTitle = () => t`Temporary chat`;

/** 임시 대화의 입력칸 위 한 줄. */
export const temporaryChatNotice = () =>
  t`This chat isn't added to memory. It is deleted 24 hours after it was opened.`;

/** 임시 대화를 지우기 전에 보인다. 지워도 남는 것이 있다. */
export const temporaryChatDeletionNotice = () =>
  t`Deleting this chat can't be undone. What was sent to the bot's model and to web services may stay there under their own rules. A server backup keeps the chat until that backup is deleted. Usage and the names of the tools used are kept without what was said.`;

/** 끝난 대화의 화면. `here`는 그 화면에서 지웠고 서버가 받았다는 뜻이다. 나머지는 까닭을 모른다. */
export const endedChatText = (here: boolean) =>
  here ? t`Deleted` : t`This chat was deleted or is no longer available.`;

/**
 * 임시 대화마다 "~까지". 나눈 말을 보이지 않으므로 언제까지인지로 가른다. 본 대화의 줄과 상한일 때의
 * 목록이 같은 글을 쓴다. 한 봇에 같은 분에 연 것이 둘 이상이면 초까지 보인다.
 */
export function temporaryChatEnds(
  chats: readonly { id: string; botName?: string; temporaryUntil?: string }[],
  locale: string,
): Map<string, string> {
  const open = chats.filter((chat) => chat.temporaryUntil);
  const until = (chat: (typeof open)[number], second?: "2-digit") => {
    const end = new Date(chat.temporaryUntil!).toLocaleString(locale, {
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
