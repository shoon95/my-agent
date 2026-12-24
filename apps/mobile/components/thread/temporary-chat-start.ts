import { useLingui } from "@lingui/react/macro";
import { openTemporaryChatOrList } from "@rakazo/core";
import {
  temporaryChatChoices,
  temporaryChatLabel,
  temporaryChatLimitNotice,
  temporaryChatOpenError,
  temporaryChatTitle,
} from "@rakazo/i18n/temporary-chat";
import { bestEffort } from "@rakazo/logging/best-effort";
import { useIsFocused, useRouter } from "expo-router";
import { useRef } from "react";
import { Alert } from "react-native";
import { dateLocaleForUi } from "../../lib/i18n/i18n";
import { presentMessageActionSheet } from "../../lib/messages/message-action-sheet";
import { useResolvedAppearance } from "../../lib/native/native";
import { rpcQuery, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { noteSideChat } from "../../lib/thread/side-chat-kind";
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
    save: (anchor: { botId: string; messageId: string }, send) =>
      openTemporaryChatOrList(
        () => send("threads/openTemporaryChat", anchor),
        () => bestEffort("read open temporary chats", send("threads/temporaryChats", undefined)),
      ),
    onSaved: ({ chat, full }, anchor) => {
      if (shown.current !== anchor.botId) return;
      if (chat) return show({ ...chat, botId: anchor.botId });
      if (!full.length) return Alert.alert(temporaryChatTitle(), temporaryChatLimitNotice());
      const again = () => shown.current === anchor.botId && open.run(anchor);
      presentMessageActionSheet({
        title: temporaryChatLimitNotice(),
        actions: temporaryChatChoices(full, dateLocaleForUi()).map(
          ({ chat: { botId, ...chat }, text }) => ({
            text,
            onPress: () => (botId ? show({ ...chat, botId }) : deletion.ask(text, chat.id, again)),
          }),
        ),
        cancel: t`Cancel`,
        more: t`More`,
        colorScheme,
      });
    },
    onFailed: (error, anchor) => {
      if (shown.current === anchor.botId)
        Alert.alert(temporaryChatTitle(), temporaryChatOpenError(error));
    },
  });
  // 옛 서버(404)이거나 아직 답을 모르면 단추를 보이지 않는다.
  if (!botId || !messageId || !support) return undefined;
  return {
    label: temporaryChatLabel(support.refusal),
    /** 까닭이 있어도 서버에 새로 묻는다. 방금 모델을 바꿨을 수 있다. */
    start: (id = messageId) => {
      if (!deletion.pending) open.run({ botId, messageId: id });
    },
  };
}
