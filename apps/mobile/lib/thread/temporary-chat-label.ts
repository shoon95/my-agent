import { temporaryChatEnds as endsIn } from "@rakazo/i18n/temporary-chat";
import { dateLocaleForUi } from "../i18n/i18n";

export { temporaryChatTitle } from "@rakazo/i18n/temporary-chat";

/** 임시 대화마다 "~까지". 날짜는 폰의 설정대로 쓴다. */
export const temporaryChatEnds = (chats: Parameters<typeof endsIn>[0]) =>
  endsIn(chats, dateLocaleForUi());
