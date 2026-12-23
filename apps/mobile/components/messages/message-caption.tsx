import { ChatMarkdown, LinkifiedText } from "@rakazo/chat-ui/native";
import { sameTimeZone, splitMentionText } from "@rakazo/core";
import type { ColorTokens, ResolvedAppearance } from "@rakazo/ui-tokens";
import { useQuery } from "@tanstack/react-query";
import { useContext, useMemo } from "react";
import { View } from "react-native";
import type { MobileMessage } from "../../lib/api/mobile-types";
import { messageTextLinks } from "../../lib/messages/message-details";
import {
  MessageMentionsContext,
  OpenPageContext,
  UserMentionsContext,
} from "../../lib/messages/message-mentions";
import { accountRpcQuery, queryClient } from "../../lib/query/query";
import { deviceTimeZone } from "../../lib/routines/routine";
import { SharedText } from "./shared-text";
import { UserMention } from "./user-mention";

export function MessageCaption({
  role,
  received,
  text,
  sharedText,
  sentAt,
  tokens,
  colorScheme,
  streaming,
}: {
  role: MobileMessage["role"];
  /** Another person's message sits on the received surface. */
  received?: boolean;
  text: string;
  /** What the person shared from another app with it; it mentions no one. */
  sharedText?: string;
  sentAt?: string;
  tokens: ColorTokens;
  colorScheme: ResolvedAppearance;
  streaming: boolean;
}) {
  const mentionLink = useContext(MessageMentionsContext);
  const userMentions = useContext(UserMentionsContext);
  const openPage = useContext(OpenPageContext);
  // Bots write times in the account's zone and the calendar form shows the phone's, so times are
  // read only while the two are the same. The inbox loads the account.
  const me = useQuery({ ...accountRpcQuery("me"), enabled: false }, queryClient).data;
  const phoneZone = deviceTimeZone();
  const timeZone =
    me && phoneZone && sameTimeZone(me.timezone ?? phoneZone, phoneZone) ? phoneZone : undefined;
  const textLinks = useMemo(
    () =>
      role === "bot" && !streaming && sentAt ? messageTextLinks(text, sentAt, timeZone) : undefined,
    [role, streaming, sentAt, text, timeZone],
  );
  const textColor = received ? tokens.foreground : tokens.chatUserForeground;
  // User messages keep literal Markdown; only explicit URLs, email addresses and page links link.
  // Links stay the bubble's text colour (underlined): link blue is too faint on chatUser.
  const own = (
    <LinkifiedText
      color={textColor}
      linkColor={textColor}
      palette={tokens}
      renderText={
        userMentions
          ? (run) =>
              splitMentionText(run, userMentions.targets).map((part, index) =>
                part.target ? (
                  <UserMention
                    key={index}
                    target={part.target}
                    label={part.text.slice(1)}
                    color={textColor}
                    onOpenBot={userMentions.onOpenBot}
                  />
                ) : (
                  part.text
                ),
              )
          : undefined
      }
      onOpenPage={openPage}
    >
      {text}
    </LinkifiedText>
  );
  if (sharedText)
    return (
      <View style={{ gap: 8 }}>
        {text ? own : null}
        <SharedText color={textColor}>
          <LinkifiedText
            color={textColor}
            linkColor={textColor}
            palette={tokens}
            onOpenPage={openPage}
          >
            {sharedText}
          </LinkifiedText>
        </SharedText>
      </View>
    );
  return role === "user" ? (
    own
  ) : (
    <ChatMarkdown
      palette={tokens}
      colorScheme={colorScheme}
      streaming={streaming}
      mentionLink={mentionLink}
      textLinks={textLinks}
      onOpenPage={openPage}
    >
      {text}
    </ChatMarkdown>
  );
}
