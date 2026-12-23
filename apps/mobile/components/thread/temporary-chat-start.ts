import { useLingui } from "@lingui/react/macro";
import { MAX_OPEN_TEMPORARY_CHATS } from "@rakazo/contracts";
import { errorCode } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging/best-effort";
import { useIsFocused, useRouter } from "expo-router";
import { useRef } from "react";
import { Alert } from "react-native";
import { errorText } from "../../lib/api/user-error";
import { presentMessageActionSheet } from "../../lib/messages/message-action-sheet";
import { useResolvedAppearance } from "../../lib/native/native";
import { rpcQuery, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { noteSideChat } from "../../lib/thread/side-chat-kind";
import { temporaryChatEnds, temporaryChatTitle } from "../../lib/thread/temporary-chat-label";
import { useDeleteTemporaryChat } from "./temporary-chat";

/**
 * 본 대화에서 임시 대화를 연다. 못 열면 까닭만 알리고 보통 곁가지로 대신 열지 않는다. 상한이 찼으면
 * 열어 둔 것을 보이고, 고른 것을 연다: 말을 보이지 않는 목록에서 바로 지우면 엉뚱한 대화를 되돌릴 수
 * 없이 잃는다. 이제 열 수 없는 대화만 여기서 확인을 받아 지운다. 그새 다른 화면이나 다른 봇으로
 * 갔으면 아무것도 띄우지 않는다: 연 대화는 본 대화의 줄로 다시 찾는다.
 */
export function useTemporaryChatStart(botId: string | undefined, messageId: string | undefined) {
  const { t } = useLingui();
  const router = useRouter();
  const colorScheme = useResolvedAppearance();
  const focused = useIsFocused();
  const shown = useRef<string>(undefined);
  shown.current = focused ? botId : undefined;
  const { data: support } = useScreenQuery(
    rpcQuery("threads/temporaryChatSupport", { botId: botId ?? "" }),
    { enabled: Boolean(botId) },
  );
  const deletion = useDeleteTemporaryChat();
  type Shown = { id: string; botId: string; temporaryUntil: string; botArchived?: boolean };
  const show = ({ botArchived, ...chat }: Shown) => {
    // 화면이 뜨기 전에 알아야 첫 글부터 폰에 적지 않는다.
    noteSideChat(chat);
    // 보관한 봇에게 보낸 말은 서버가 "없는 대화"로 거절해, 멀쩡한 대화가 끝난 것처럼 보인다.
    const readOnly = botArchived && { readOnly: "1" };
    const params = { botId: chat.botId, sideThreadId: chat.id, ...readOnly };
    router.push({ pathname: "/thread", params });
  };
  const open = useSave({
    save: async (anchor: { botId: string; messageId: string }, send) => {
      for (let again = false; ; again = true) {
        try {
          return { chat: await send("threads/openTemporaryChat", anchor) };
        } catch (error) {
          if (errorCode(error) !== "TEMPORARY_CHAT_LIMIT") throw error;
        }
        const list = send("threads/temporaryChats", undefined);
        const full = await bestEffort("read open temporary chats", list);
        // 그새 자리가 났으면 한 번만 더 연다.
        if (again || !full || full.length >= MAX_OPEN_TEMPORARY_CHATS) return { full: full ?? [] };
      }
    },
    onSaved: ({ chat, full }, anchor) => {
      if (shown.current !== anchor.botId) return;
      if (chat) return show({ ...chat, botId: anchor.botId });
      const none = t`You can't open more temporary chats. Delete one that's open, then try again.`;
      if (!full.length) return Alert.alert(temporaryChatTitle(), none);
      const ends = temporaryChatEnds(full);
      const again = () => shown.current === anchor.botId && open.run(anchor);
      presentMessageActionSheet({
        title: none,
        actions: full.map(({ id, botId, botName, ...chat }) => {
          const title = botName || t`A bot you can't access`;
          const status = ends.get(id);
          const text = t`${title}, ${status}`;
          return {
            text,
            onPress: () => (botId ? show({ ...chat, id, botId }) : deletion.ask(text, id, again)),
          };
        }),
        cancel: t`Cancel`,
        more: t`More`,
        colorScheme,
      });
    },
    onFailed: (error, anchor) => {
      if (shown.current !== anchor.botId) return;
      // 단추를 보인 서버는 이 요청을 안다. "없음"은 여는 사이 그 답이나 봇을 더는 볼 수 없게 된 것이다.
      const gone = errorCode(error) === "NOT_FOUND";
      Alert.alert(temporaryChatTitle(), gone ? t`Original message unavailable` : errorText(error));
    },
  });
  // 옛 서버(404)이거나 아직 답을 모르면 단추를 보이지 않는다.
  if (!botId || !messageId || !support) return undefined;
  const refusal = support.refusal && errorText({ code: support.refusal });
  return {
    /** 화면 읽기가 단추에서 읽는 글. 지금 열 수 없으면 까닭까지 읽는다. */
    label: refusal ? `${temporaryChatTitle()}. ${refusal}` : temporaryChatTitle(),
    /** 까닭이 있어도 서버에 새로 묻는다. 방금 모델을 바꿨을 수 있다. */
    start: (id = messageId) => {
      if (!deletion.pending) open.run({ botId, messageId: id });
    },
  };
}
