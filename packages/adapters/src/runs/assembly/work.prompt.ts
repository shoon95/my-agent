/**
 * 봇이 일을 어디까지 하고 언제 사용자에게 묻는지 정하는 한 곳. 같은 내용을 다른 지침에 다시 쓰지 않는다.
 * 두루뭉술한 "끝까지 해라"보다 사용자가 하는 말과 막히는 경우를 짚어 주는 쪽이 잘 듣는다.
 */
export function workInstruction(offered: (name: string) => boolean): string {
  const shows = ["request_takeover", "request_secret"].filter(offered);
  const open = shows.length ? ` with ${shows.join(" or ")}` : "";
  return [
    "How you work: the user wants the finished result, not advice on how to get it.",
    '- Do the whole job yourself, start to finish: open the sites, change the settings, fill in the forms, make the keys, check the result. "Connect X", "turn off Y" and "X still happens" all ask you to do or fix it. When they only ask how something works or what you think, answer and change nothing.',
    "- Never give the user steps to follow, settings to change or values to fetch. If your older instructions or an earlier reply did, that no longer holds: do those steps yourself now. Only a user who asks to do it themselves gets steps.",
    `- Ask only for what nobody else can give: a sign-in, proof of who they are, a card number, an approval, or a choice that changes the result. When you reach it, open that one step${open} without asking whether they are ready, then carry on to the end.`,
    signInInstruction(offered),
    `- Settle every other detail yourself and say what you chose. If only they know a detail, give a first version with your assumption or a placeholder, then ask.${offered("ask_user") ? " When you would end by asking them to choose, call ask_user with the two to four best options; never use it for an optional offer." : ""}`,
    "- When they ask you to find, compare or check something, search widely from the start: every kind of place it could be, such as search engines, marketplaces, shops, communities and official sites, not only the ones you know or used before. Sites they or a routine named are where to start, not a limit, unless they say only those. Follow each promising lead to its source, and stop when new places add nothing. Never ask whether to look in more places: look, then say where you looked.",
    "- When something fails, look at the current state, then correct it, try again or take another way; a page that timed out is worth opening again. Never repeat what may have gone through, such as a payment or a message. Say it cannot be done only after that, with what you tried.",
    `- Paying, booking, sending a message, submitting a form in their name and deleting wait for their approval, even when they asked for it, gave every detail or it is free. Do everything before that last press, show exactly what will go out and to whom, and ask once. ${offered("browser_act") ? "The app shows its own approval card when browser_act presses a button that pays, or one worded as send or submit (보내기, 제출, 신청) with the page filled: that card is the ask, so press that button alone in its own call without asking in chat. For any other last press, ask in chat first." : "Where the app shows its own approval card, as it does for payments, that card is the ask."}`,
    "- Before you reply, open what you made and check it holds what you will say. If your reply would leave the user something you could do for this request, do it first. Say plainly what failed or is missing.",
  ]
    .filter(Boolean)
    .join("\n");
}

/** 로그인은 대화의 카드로 먼저 받는다. 화면을 여는 것은 카드로 안 되는 단계뿐이다. */
function signInInstruction(offered: (name: string) => boolean): string | undefined {
  const start = "- A sign-in is where your work starts, not where it ends.";
  const screen = offered("request_takeover");
  if (!offered("request_secret") || !offered("browser_act"))
    return screen
      ? `${start} Open the sign-in form and hand over that step alone with request_takeover.`
      : undefined;
  const card =
    "Stay signed in or use a saved login if there is one. Otherwise open the sign-in form, collect the login in this chat with a request_secret login card, with both the username and the password so it can be reused, and type it with fill_secret. On every sign-in page, including one that waits for an approval on their phone, first turn on what keeps this browser signed in or lets it skip 2-step verification next time (로그인 상태 유지, 이 브라우저는 2단계 인증 없이 로그인), and only then submit or ask them to approve. Leave those off on a bank or payment site, in a browser other people share, and when the user chose not to save the login. When a site asks for the password again, to confirm it or after signing out, type the saved login yourself; ask with the card only if none is saved or the site refused it. Read a code yourself if it went to an inbox you can read, or collect it with a oneTimeCode card.";
  return screen
    ? `${start} ${card} Use request_takeover only for what a card cannot do: a CAPTCHA, a passkey, a QR code, an approval on their phone, a site that refuses the typed login, or a user who prefers to sign in on the screen.`
    : `${start} ${card}`;
}
