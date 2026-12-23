import { useLingui } from "@lingui/react/macro";
import { typeScale } from "@rakazo/ui-tokens";
import { Stack, useIsFocused, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";
import { Alert, Pressable, ScrollView, Text } from "react-native";
import { errorText } from "../../lib/api/user-error";
import { composerDraftScope } from "../../lib/composer/composer-draft";
import { useContentBottomInset } from "../../lib/layout/content-bottom-inset";
import { announceToScreenReader } from "../../lib/native/announce";
import { useMobileTokens } from "../../lib/native/native";
import { useSave } from "../../lib/query/query";
import { useReturnedText } from "../../lib/thread/send/returned-text";
import {
  cancelOr,
  closeSideChat,
  copyReturnedText,
  endedChatText,
  leavesEndedChat,
  useForgetSideChatEnd,
  useSideChatEnd,
} from "../../lib/thread/side-chat-end";
import { sideChatKind } from "../../lib/thread/side-chat-kind";
import { NativeSymbol } from "../native/native-symbol";
import { trailingHeaderOptions } from "../native/sheet-header";
import { EmptyState } from "../ui/empty-state";

/** 폰에서 임시 대화를 지우는 하나뿐인 길. 늘 무엇이 남는지 먼저 알리고, "삭제"를 눌러야 지운다. */
export function useDeleteTemporaryChat() {
  const { t } = useLingui();
  const close = useSave({
    // 화면을 나간 뒤에도 끝난 것을 적어 알림을 지우고, 실패도 알린다. 모르면 지워진 줄 안다.
    save: ({ id: sideThreadId }: { id: string; deleted?: () => unknown }, send) =>
      closeSideChat(
        sideThreadId,
        () => send("threads/closeTemporaryChat", { sideThreadId }),
        (error) => Alert.alert(t`Could not remove`, errorText(error)),
      ),
    onSaved: (_, { deleted }) => deleted?.(),
  });
  const ask = (title: string, id: string, deleted?: () => unknown) =>
    Alert.alert(
      title,
      t`Deleting this chat can't be undone. What was sent to the bot's model and to web services may stay there under their own rules. A server backup keeps the chat until that backup is deleted. Usage and the names of the tools used are kept without what was said.`,
      cancelOr({
        text: t`Delete`,
        style: "destructive",
        onPress: () => close.run({ id, deleted }),
      }),
    );
  return { ask, pending: close.pending };
}

/** 임시 대화의 머리글과 입력칸 위 한 줄. 보통 곁가지로 알려진 대화에는 `id`를 넘기지 않는다. */
export function useTemporaryChat(id: string | undefined) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const deletion = useDeleteTemporaryChat();
  if (!id || sideChatKind(id) !== "temporary") return { closing: false };
  const explain = () => deletion.ask(t`Temporary chat`, id);
  return {
    closing: deletion.pending,
    headerOptions: {
      title: t`Temporary chat`,
      headerBackVisible: true,
      ...trailingHeaderOptions(t`Delete`, explain, deletion.pending),
    },
    about: (
      <Pressable
        accessibilityRole="button"
        // 글은 안내라서, 누르면 지우는 창이 열리는 것을 화면 읽기에 따로 알린다.
        accessibilityHint={t`Delete`}
        disabled={deletion.pending}
        onPress={explain}
        // 말 위에 떠 있으므로 바탕을 깔되, 봇의 말풍선처럼 보이지 않게 화면과 같은 색을 쓴다.
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
          minHeight: 44,
          backgroundColor: tokens.background,
        }}
      >
        <Text style={{ flexShrink: 1, color: tokens.mutedForeground, ...typeScale.footnote }}>
          {t`This chat isn't added to memory. It is deleted 24 hours after it was opened.`}
        </Text>
        <NativeSymbol
          ios="info.circle"
          android="information-circle-outline"
          size={14}
          color={tokens.mutedForeground}
        />
      </Pressable>
    ),
  };
}

/** 끝난 임시 대화. 나눈 말은 없고, 보내지 못한 글이 있으면 돌려준다. */
export function EndedSideChat(props: { id: string; userId: string; unknownTitle: string }) {
  const { id, userId, unknownTitle } = props;
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const router = useRouter();
  const { botId } = useLocalSearchParams<{ botId?: string }>();
  const focused = useIsFocused();
  const bottomInset = useContentBottomInset();
  const end = useSideChatEnd(id);
  const text = useReturnedText(id, composerDraftScope(userId, botId, undefined, id, id));
  const copy = text ? copyReturnedText(text) : null;
  useEffect(() => announceToScreenReader(endedChatText(end)), [id]);
  useForgetSideChatEnd(id);
  useEffect(() => {
    if (leavesEndedChat(end, text, focused) && router.canGoBack()) router.back();
  }, [end, text]);
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      style={{ flex: 1, backgroundColor: tokens.background }}
      contentContainerStyle={{ flexGrow: 1, paddingBottom: bottomInset }}
    >
      <Stack.Screen
        options={{
          title: sideChatKind(id) === "temporary" ? t`Temporary chat` : unknownTitle,
          headerBackVisible: true,
          headerRight: () => null,
          unstable_headerRightItems: undefined,
        }}
      />
      <EmptyState
        message={endedChatText(end)}
        // 글이 길어도 보이도록 단추를 글 위에 둔다.
        action={copy ? { label: copy.text, onPress: copy.onPress } : undefined}
        style={{ flexGrow: 1, flexShrink: 0, flexBasis: "auto" }}
      >
        {text ? (
          <Text
            selectable
            style={{
              alignSelf: "stretch",
              marginTop: 12,
              borderRadius: 18,
              padding: 16,
              backgroundColor: tokens.card,
              color: tokens.foreground,
              ...typeScale.body,
            }}
          >
            {text}
          </Text>
        ) : null}
      </EmptyState>
    </ScrollView>
  );
}
