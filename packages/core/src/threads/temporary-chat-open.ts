import { MAX_OPEN_TEMPORARY_CHATS } from "@rakazo/contracts";
import { errorCode } from "../primitives/user-error.js";

/**
 * 임시 대화를 연다. 상한이 찼으면 열지 않고 열어 둔 것을 `full`로 준다. 목록을 읽는 사이 자리가
 * 났으면 한 번만 더 연다. `list`는 읽지 못하면 아무것도 주지 않고, 그때 `full`은 비어 있다.
 */
export async function openTemporaryChatOrList<Chat, Open>(
  open: () => Promise<Chat>,
  list: () => Promise<readonly Open[] | undefined>,
) {
  for (let again = false; ; again = true) {
    try {
      return { chat: await open() };
    } catch (error) {
      if (errorCode(error) !== "TEMPORARY_CHAT_LIMIT") throw error;
    }
    const full = await list();
    if (again || !full || full.length >= MAX_OPEN_TEMPORARY_CHATS) return { full: full ?? [] };
  }
}
