import { useLingui } from "@lingui/react/macro";
import { typeScale } from "@rakazo/ui-tokens";
import { Stack, useIsFocused, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";
import { Alert, ScrollView, Text } from "react-native";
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
import { NativeActionButton } from "../native/native-action-button";
import { trailingHeaderOptions } from "../native/sheet-header";
import { EmptyState } from "../ui/empty-state";

/** 임시 대화의 머리글. 보통 곁가지로 알려진 대화에는 `id`를 넘기지 않는다. */
export function useTemporaryChat(id: string | undefined) {
  const { t } = useLingui();
  const close = useSave({
    // 화면을 나간 뒤에도 끝난 것을 적어 알림을 지우고, 실패도 알린다. 모르면 지워진 줄 안다.
    save: (sideThreadId: string, send) =>
      closeSideChat(
        sideThreadId,
        () => send("threads/closeTemporaryChat", { sideThreadId }),
        (error) => Alert.alert(t`Could not remove`, errorText(error)),
      ),
  });
  if (!id || sideChatKind(id) !== "temporary") return { closing: false };
  const explain = () =>
    Alert.alert(
      t`Temporary chat`,
      t`Deleting this chat can't be undone. What was sent to the bot's model and to web services may stay there under their own rules. A server backup keeps the chat until that backup is deleted. Usage and the names of the tools used are kept without what was said.`,
      cancelOr({ text: t`Delete`, style: "destructive", onPress: () => close.run(id) }),
    );
  return {
    closing: close.pending,
    headerOptions: {
      title: t`Temporary chat`,
      headerBackVisible: true,
      ...trailingHeaderOptions(t`Delete`, explain, close.pending),
    },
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
        style={{ flexGrow: 1, flexShrink: 0, flexBasis: "auto" }}
      >
        {copy ? (
          <>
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
            <NativeActionButton
              label={copy.text}
              prominence="secondary"
              fill={false}
              style={{ alignSelf: "center" }}
              onPress={copy.onPress}
            />
          </>
        ) : null}
      </EmptyState>
    </ScrollView>
  );
}
