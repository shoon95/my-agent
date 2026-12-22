import { ChatMarkdown, LinkifiedText } from "@rakazo/chat-ui/native";
import { splitMentionText } from "@rakazo/core";
import type { ColorTokens, ResolvedAppearance } from "@rakazo/ui-tokens";
import { useContext } from "react";
import { View } from "react-native";
import type { MobileMessage } from "../../lib/api/mobile-types";
import {
  MessageMentionsContext,
  OpenPageContext,
  UserMentionsContext,
} from "../../lib/messages/message-mentions";
import { SharedText } from "./shared-text";
import { UserMention } from "./user-mention";

export function MessageCaption({
  role,
  received,
  text,
  sharedText,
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
  tokens: ColorTokens;
  colorScheme: ResolvedAppearance;
  streaming: boolean;
}) {
  const mentionLink = useContext(MessageMentionsContext);
  const userMentions = useContext(UserMentionsContext);
  const openPage = useContext(OpenPageContext);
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
      onOpenPage={openPage}
    >
      {text}
    </ChatMarkdown>
  );
}
