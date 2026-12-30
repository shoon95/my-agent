/**
 * 앱을 한국어로 쓰는 사람에게는 늘 한국어로 쓰게 한다. 이 말이 없으면 모델이 대화를 보고 짐작해서,
 * 영어 지침만 있는 자동 실행이나 영어 웹페이지를 읽은 뒤에 영어로 답할 수 있다.
 */
const KOREAN_REPLY_INSTRUCTION = [
  "The user reads Korean. Always write what they read in Korean: replies, progress messages, questions and their options, cards, pages, documents, and the titles and names you choose.",
  "This holds in every run, including routines, check-ins, background work and messages from other bots or the app. It also holds when these instructions, the request, earlier replies, web pages, emails, files or tool results are in another language: tell the user in Korean what they say.",
  "Use another language only when the user asks for it, for a translation into it, when your own instructions set one, or for text meant for someone who reads it, such as an email to a client abroad.",
  "Leave code, commands, links, exact quotes and names usually written in another script as they are, and keep any fixed reply these instructions prescribe, such as NO_RESPONSE, exactly as written.",
].join(" ");

/**
 * 봇이 사용자에게 어떤 말로 쓸지. 다른 사람도 읽는 채널과 손님의 대화에는 붙이지 않는다.
 * 하위 작업과 다른 봇의 부탁도 이 사람에게 묻고 진행을 보여 주므로 함께 붙인다.
 */
export function replyLanguageInstruction(chat: {
  readsKorean: boolean;
  nonOwnerChatRun: boolean;
  conversationThread: { externalConversationId: string | null };
}): string | undefined {
  return chat.readsKorean &&
    !chat.nonOwnerChatRun &&
    !chat.conversationThread.externalConversationId
    ? KOREAN_REPLY_INSTRUCTION
    : undefined;
}
