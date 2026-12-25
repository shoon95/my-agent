import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useTimeout } from "@rakazo/chat-ui/hooks";
import { useIsFocused, useNavigation, usePreventRemove } from "expo-router";
import { StackActions } from "expo-router/react-navigation";
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { Alert, Image, Text, useWindowDimensions, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ShareSendPanel } from "../components/composer/share-send-panel";
import { GlassIconButton } from "../components/native/glass-icon-button";
import { NativeSymbol } from "../components/native/native-symbol";
import type { MobileBot } from "../lib/api/mobile-types";
import { useMainBot } from "../lib/bots/main-bot";
import {
  cancelIncomingShare,
  chooseIncomingShareThread,
  getIncomingShare,
  renewIncomingShare,
  subscribeIncomingShare,
} from "../lib/composer/incoming-share";
import { sharePreview } from "../lib/composer/share-preview";
import { useSideInsets } from "../lib/layout/side-insets";
import { useMobileTokens } from "../lib/native/native";
import { recordMobileShareAction, reportMobileError } from "../lib/platform/monitoring";
import { useShareSend } from "../lib/thread/send/share-send";
import { sideChatKind } from "../lib/thread/side-chat-kind";
import { HomeSession } from "./index";

type LeaveAttempt = {
  action: "select" | "close" | "sign_in";
  navigate: () => void;
  releaseChoice?: () => void;
};

const TRANSITION_TIMEOUT_MS = 2_000;

export default function ShareRoute() {
  const sideInsets = useSideInsets();
  const navigation = useNavigation();
  const focused = useIsFocused();
  const share = useSyncExternalStore(subscribeIncomingShare, getIncomingShare);
  const leaving = useRef(false);
  const [attempt, setAttempt] = useState<LeaveAttempt | null>(null);
  const tokens = useMobileTokens();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const { t } = useLingui();
  const allowRemoval = usePreventRemove(!attempt, ({ data, repeat }) => {
    const payload = data.action.payload;
    // Authentication temporarily replaces the picker; sign-in returns here with the share.
    if (payload && "name" in payload && payload.name === "sign-in") {
      leave({ action: "sign_in", navigate: repeat });
      return;
    }
    close();
  });
  const leave = (next: LeaveAttempt) => {
    if (leaving.current) return;
    leaving.current = true;
    setAttempt(next);
    allowRemoval();
  };
  // The prevention registry is React state too: same-tick navigation still sees the guard.
  useEffect(() => {
    if (!attempt) return;
    recordMobileShareAction(attempt.action);
    attempt.navigate();
  }, [attempt]);
  useTimeout(
    () => {
      // The picker can still be mounted when the destination already owns focus.
      if (!attempt || !navigation.isFocused()) return;
      attempt.releaseChoice?.();
      leaving.current = false;
      setAttempt(null);
      reportMobileError(new Error("Share picker navigation did not complete"), "mobile.share", {
        screen: "share",
        action: attempt.action,
      });
    },
    attempt && focused ? TRANSITION_TIMEOUT_MS : null,
    attempt,
  );
  const close = () => {
    if (leaving.current) return;
    direct.stop();
    // Only what is on screen closes: a share that arrived while it was sent shows next.
    if (direct.sending && share) return;
    cancelIncomingShare();
    leave({
      action: "close",
      navigate: () => {
        const stack = navigation.getState();
        if (!stack) return;
        // Dismiss just this picker. A screen underneath may have an unsaved draft.
        const action = stack.index > 0 ? StackActions.pop() : StackActions.replace("index");
        navigation.dispatch({ ...action, target: stack.key });
      },
    });
  };
  const closeOnce = useEffectEvent(close);

  /** Goes back to the bot's chat right underneath, or opens it in the picker's place. */
  const showChat = (params: { botId: string; name: string; spaceId?: string }, sent: boolean) => {
    const stack = navigation.getState();
    if (!stack) return;
    const previous = stack.routes[stack.index - 1];
    const under = previous?.params;
    // 임시 대화는 공유를 받지 않는다. 거기로 돌아가면 고른 것이 말없이 사라진다.
    // 바로 보낸 글은 본 대화에 있어 어느 곁가지에서도 보이지 않는다.
    const side = under && "sideThreadId" in under ? String(under.sideThreadId) : undefined;
    const showsShare = !side || (!sent && sideChatKind(side) === "ordinary");
    const sameBot = under && "botId" in under && under.botId === params.botId;
    const action =
      previous?.name === "thread" && sameBot && showsShare
        ? StackActions.pop()
        : StackActions.replace("thread", params);
    navigation.dispatch({ ...action, target: stack.key });
  };
  const { me, spaces, main: chief } = useMainBot();
  // An older server does not say which chat this is, so it could not refuse one made shared since.
  const main = chief?.threadId ? chief : undefined;
  const bySpace = spaces.data?.spaces;
  const beside = Boolean(main) && width > height;
  // 가로에서는 창을 반씩 쓴다. `flex`로 나누면 세로에서 돌렸을 때 세로 칸의 높이가 폭에 더해진다.
  const half = width / 2;
  const direct = useShareSend({
    limits: me,
    onSent: ({ id, name, spaceId }) =>
      leave({
        action: "select",
        navigate: () => showChat({ botId: id, name, spaceId }, true),
      }),
    onFailed: (reason) => Alert.alert(t`Failed to send message`, reason),
  });
  // A share being sent is already taken, but stays on screen until its chat opens.
  const shown = direct.sending ?? share;

  useEffect(() => {
    if (!shown && focused) closeOnce();
  }, [shown, focused]);

  const open = (bot: Pick<MobileBot, "id" | "name">) => {
    // The choice would go to a share that is not on screen yet.
    if (leaving.current || direct.sending) return;
    const releaseChoice = chooseIncomingShareThread(bot.id);
    if (!releaseChoice) return;
    leave({
      action: "select",
      releaseChoice,
      navigate: () => showChat({ botId: bot.id, name: bot.name }, false),
    });
  };
  const preview = shown ? sharePreview(shown, Boolean(main)) : null;
  const ink = main ? tokens.foreground : tokens.mutedForeground;
  const content = preview ? (
    <View style={{ gap: 8 }}>
      {preview.text ? (
        <Text numberOfLines={main ? undefined : 2} style={{ fontSize: 15, color: ink }}>
          {preview.text}
        </Text>
      ) : null}
      {preview.images.length ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {preview.images.map((file, index) => (
            <Image
              key={`${file.uri}:${index}`}
              source={{ uri: file.uri }}
              style={{ width: 48, height: 48, borderRadius: 8, backgroundColor: tokens.muted }}
            />
          ))}
          {preview.extraImages ? (
            <Text style={{ alignSelf: "center", color: tokens.mutedForeground }}>
              +{preview.extraImages}
            </Text>
          ) : null}
        </View>
      ) : null}
      {preview.fileCount ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <NativeSymbol
            ios="doc"
            android="document-outline"
            size={20}
            color={tokens.mutedForeground}
          />
          <Text numberOfLines={main ? undefined : 1} style={{ flex: 1, fontSize: 15, color: ink }}>
            {preview.fileName ?? t`${ph({ count: preview.fileCount })} files`}
          </Text>
        </View>
      ) : null}
    </View>
  ) : null;

  return (
    <KeyboardAvoidingView
      behavior="padding"
      style={{
        flex: 1,
        backgroundColor: tokens.background,
        paddingTop: insets.top + 8,
      }}
    >
      <View
        style={[
          {
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
            marginHorizontal: 16,
            marginBottom: 12,
          },
          sideInsets,
        ]}
      >
        <GlassIconButton
          testID="share-close"
          accessibilityLabel={t`Close`}
          ios="xmark"
          android="close"
          size={44}
          color={tokens.foreground}
          fallbackStyle={{ backgroundColor: tokens.muted }}
          onPress={close}
        />
        <Text
          accessibilityRole="header"
          style={{ fontSize: 20, fontWeight: "600", color: tokens.foreground }}
        >
          {t`Share to`}
        </Text>
      </View>
      {/* The chat list keeps its room: below the panel, or beside it on a wide window. */}
      <View style={{ flex: 1, flexDirection: beside ? "row" : "column" }}>
        {preview ? (
          <View
            style={[
              main
                ? beside
                  ? { width: half - 32, marginHorizontal: 16 }
                  : { flexShrink: 1, maxHeight: height * 0.7, marginHorizontal: 16 }
                : { marginHorizontal: 20 },
              { paddingBottom: 12 },
              beside ? { paddingLeft: sideInsets.paddingLeft } : sideInsets,
            ]}
          >
            {main ? (
              <ShareSendPanel
                key={shown?.generation}
                bot={main}
                spaceName={
                  bySpace && bySpace.length > 1
                    ? bySpace.find((space) => space.id === main.spaceId)?.name
                    : undefined
                }
                sending={direct.sending !== null}
                onWrite={renewIncomingShare}
                onSend={(note) => {
                  if (!leaving.current) void direct.send(main, note);
                }}
              >
                {content}
              </ShareSendPanel>
            ) : (
              content
            )}
          </View>
        ) : null}
        <HomeSession onShareSelect={open} rightPane={beside ? half : undefined} />
      </View>
    </KeyboardAvoidingView>
  );
}
