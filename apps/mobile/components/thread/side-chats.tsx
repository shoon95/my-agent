import { useLingui } from "@lingui/react/macro";
import type { SlashActionId } from "@rakazo/core";
import { isDurableMessage, newClientId } from "@rakazo/core";
import { useRouter } from "expo-router";
import { useEffect, useMemo, useRef } from "react";
import { Alert, Pressable, Text } from "react-native";

import { useSpaceChanges } from "../../lib/api/roster-signals";
import { errorText } from "../../lib/api/user-error";
import { useMobileTokens } from "../../lib/native/native";
import { rpcQuery, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { noteSideChat } from "../../lib/thread/side-chat-kind";
import { temporaryChatEnds, temporaryChatTitle } from "../../lib/thread/temporary-chat-label";
import { useTemporaryChatStart } from "./temporary-chat-start";

export function useSideChats(botId: string | undefined, messages: readonly { id: string }[]) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const router = useRouter();
  const messageId = messages.findLast(isDurableMessage)?.id;
  const { data, refetch } = useScreenQuery(
    rpcQuery("threads/sideChats", { botId: botId ?? "", temporary: true }),
    { enabled: Boolean(botId) },
  );
  // 다른 기기에서 열거나 지운 임시 대화를 따라간다. 앱으로 돌아올 때는 위의 조회가 읽는다.
  useSpaceChanges("sideChats", refetch, Boolean(botId), { onForeground: false });
  useEffect(() => data?.forEach(noteSideChat), [data]);
  const receipts = useMemo(() => {
    const rows = new Map<string, React.ReactNode[]>();
    const ends = temporaryChatEnds(data ?? []);
    if (botId)
      for (const chat of data ?? []) {
        const end = ends.get(chat.id);
        const links = rows.get(chat.messageId) ?? [];
        links.push(
          <Pressable
            key={chat.id}
            accessibilityRole="button"
            onPress={() =>
              router.push({ pathname: "/thread", params: { botId, sideThreadId: chat.id } })
            }
            style={{
              paddingVertical: 12,
              paddingHorizontal: 16,
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
            }}
          >
            {end ? (
              // 언제까지인지가 잘리면 어느 대화인지 모르므로, 좁으면 이어서 줄을 바꾼다.
              <Text style={{ color: tokens.foreground, flexShrink: 1 }}>
                <Text style={{ color: tokens.mutedForeground }}>{temporaryChatTitle()}</Text> {end}
              </Text>
            ) : (
              <>
                <Text style={{ color: tokens.mutedForeground }}>{t`Side chat`}</Text>
                <Text numberOfLines={1} style={{ color: tokens.foreground, flexShrink: 1 }}>
                  {chat.question}
                </Text>
              </>
            )}
            <Text accessibilityElementsHidden style={{ color: tokens.mutedForeground }}>
              ›
            </Text>
          </Pressable>,
        );
        rows.set(chat.messageId, links);
      }
    return rows;
  }, [botId, data, router, t, tokens]);
  const retry = useRef<{ question: string; nonce: string } | null>(null);
  const create = useSave({
    sensitive: true,
    save: async ({ question }: { question: string; onSent?: () => void }, send) => {
      const clientNonce =
        retry.current?.question === question ? retry.current.nonce : newClientId();
      retry.current = { question, nonce: clientNonce };
      const { id } = await send("threads/startSideChat", {
        botId: botId!,
        messageId: messageId!,
        clientNonce,
      });
      if (question)
        await send("threads/send", {
          botId: botId!,
          sideThreadId: id,
          expectedThreadId: id,
          text: question,
          clientNonce,
        });
      return id;
    },
    onSaved: (id, input) => {
      noteSideChat({ id });
      retry.current = null;
      input.onSent?.();
      router.push({ pathname: "/thread", params: { botId, sideThreadId: id } });
    },
    onFailed: (error) => Alert.alert(t`Couldn’t start the side chat.`, errorText(error)),
  });
  const start =
    botId && messageId
      ? (question: string, onSent?: () => void) => create.run({ question, onSent })
      : undefined;
  const temporaryChat = useTemporaryChatStart(botId, messageId);
  const hiddenSlashActions: SlashActionId[] = [];
  if (!start) hiddenSlashActions.push("side-chat");
  if (!temporaryChat) hiddenSlashActions.push("temporary-chat");
  return { receipts, start, temporaryChat, hiddenSlashActions };
}
