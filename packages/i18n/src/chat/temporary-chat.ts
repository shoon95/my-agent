import { t } from "@lingui/core/macro";
import type { TemporaryChatRefusal } from "@rakazo/contracts";
import { errorCode } from "@rakazo/core";
import { errorText } from "../user-error.js";

export const temporaryChatTitle = () => t`Temporary chat`;

/** 화면 읽기가 여는 단추에서 읽는 글. 지금 열 수 없으면 까닭까지 읽는다. */
export const temporaryChatLabel = (refusal: TemporaryChatRefusal | null) =>
  refusal ? `${temporaryChatTitle()}. ${errorText({ code: refusal })}` : temporaryChatTitle();

/**
 * 열지 못한 까닭. 단추를 보인 서버는 이 요청을 안다. "없음"은 여는 사이 그 답이나 봇을 더는 볼 수
 * 없게 된 것이다.
 */
export const temporaryChatOpenError = (error: unknown) =>
  errorCode(error) === "NOT_FOUND" ? t`Original message unavailable` : errorText(error);

/** 상한이 찼을 때 보인다. */
export const temporaryChatLimitNotice = () =>
  t`You can't open more temporary chats. Delete one that's open, then try again.`;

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

/** 열어 둔 임시 대화를 고르는 줄. 나눈 말은 보이지 않고 봇 이름과 언제까지인지로 가른다. */
export function temporaryChatChoices<
  Chat extends { id: string; botName: string; temporaryUntil: string },
>(chats: readonly Chat[], locale: string) {
  const ends = temporaryChatEnds(chats, locale);
  return chats.map((chat) => {
    const title = chat.botName || t`A bot you can't access`;
    const status = ends.get(chat.id)!;
    return { chat, title, status, text: t`${title}, ${status}` };
  });
}
