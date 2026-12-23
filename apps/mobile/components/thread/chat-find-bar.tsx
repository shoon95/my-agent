import { useLingui } from "@lingui/react/macro";
import type { ComponentProps } from "react";
import { useEffect, useEffectEvent, useState } from "react";
import { ActivityIndicator, BackHandler, Pressable, Text, TextInput, View } from "react-native";
import { mobileTokens, resolveMobileAppearance } from "../../lib/appearance/appearance";
import { announceToScreenReader } from "../../lib/native/announce";
import type { ChatFindProps } from "../../lib/thread/chat-find";
import { useChatFind } from "../../lib/thread/chat-find";
import type { ThreadColumnPadding } from "../../lib/thread/scroll/thread-edges";
import { GlassSurface } from "../native/glass-surface";
import { NativeSymbol } from "../native/native-symbol";

/** The open chat's find bar; another chat on the same screen starts without one. */
export function useChatFindBar(threadKey: string | undefined) {
  const [openIn, setOpenIn] = useState<string | null>(null);
  const [findBarHeight, setFindBarHeight] = useState(0);
  useEffect(() => () => setOpenIn(null), [threadKey]);
  function renderFindBar(props: Omit<ComponentProps<typeof ChatFindBar>, "onHeight" | "onClose">) {
    if (!threadKey || openIn !== threadKey) return null;
    return (
      <ChatFindBar
        key={threadKey}
        {...props}
        onHeight={setFindBarHeight}
        onClose={() => setOpenIn(null)}
      />
    );
  }
  return { openFindBar: () => setOpenIn(threadKey ?? null), findBarHeight, renderFindBar };
}

/** Finds text in the open chat, over the top of its messages. */
function ChatFindBar({
  top,
  columnPadding,
  focused,
  onHeight,
  onClose,
  ...chat
}: ChatFindProps & {
  top: number;
  columnPadding: ThreadColumnPadding;
  focused: boolean;
  /** The height the bar covers, 0 once it is gone. */
  onHeight: (height: number) => void;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const tokens = mobileTokens();
  const { query, setQuery, searching, found, step, goBack } = useChatFind(chat);
  const total = found?.ids.length ?? 0;
  const count = found && total ? `${found.index + 1}/${total}${found.more ? "+" : ""}` : "";
  const notes = [
    found && !total ? t`No matches` : "",
    found?.loadedOnly === "offline" ? t`Not connected. Searched only the loaded messages.` : "",
    found?.loadedOnly === "failed"
      ? t`Could not search the whole chat. Searched only the loaded messages.`
      : "",
  ].filter(Boolean);
  const result = [count, ...notes].filter(Boolean).join("\n");

  useEffect(() => {
    if (result) announceToScreenReader(result);
  }, [result]);
  useEffect(() => () => onHeight(0), [onHeight]);

  function close() {
    goBack();
    onClose();
  }
  const closeOnBack = useEffectEvent(() => {
    close();
    return true;
  });
  // Only the focused chat answers Back, so a screen opened over it still closes first.
  useEffect(() => {
    if (!focused) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => closeOnBack());
    return () => subscription.remove();
  }, [focused]);

  return (
    <View
      onLayout={(event) => onHeight(event.nativeEvent.layout.height)}
      pointerEvents="box-none"
      style={{ position: "absolute", top, start: 0, end: 0, paddingBottom: 8, ...columnPadding }}
    >
      <GlassSurface
        shape="roundedRectangle"
        cornerRadius={22}
        style={{ borderRadius: 22, paddingStart: 14, paddingEnd: 6 }}
        fallbackStyle={{
          borderWidth: 1,
          borderColor: tokens.glassStroke,
          backgroundColor: tokens.glassFill,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <TextInput
            testID="chat-find-field"
            accessibilityLabel={t`Find in chat`}
            autoFocus
            value={query}
            onChangeText={setQuery}
            onSubmitEditing={() => step(1)}
            submitBehavior="submit"
            placeholder={t`Find in chat`}
            placeholderTextColor={tokens.mutedForeground}
            autoCorrect={false}
            autoCapitalize="none"
            returnKeyType="search"
            keyboardAppearance={resolveMobileAppearance()}
            style={{ flex: 1, minHeight: 44, fontSize: 17, color: tokens.foreground }}
          />
          {searching ? <ActivityIndicator color={tokens.mutedForeground} /> : null}
          {count ? (
            <Text
              style={{
                color: tokens.mutedForeground,
                fontSize: 15,
                fontVariant: ["tabular-nums"],
              }}
            >
              {count}
            </Text>
          ) : null}
          <BarButton
            label={t`Previous match`}
            ios="chevron.up"
            android="chevron-up"
            disabled={!total}
            onPress={() => step(1)}
          />
          <BarButton
            label={t`Next match`}
            ios="chevron.down"
            android="chevron-down"
            disabled={!total}
            onPress={() => step(-1)}
          />
          <BarButton label={t`Close`} ios="xmark" android="close" onPress={close} />
        </View>
        {notes.map((note) => (
          <Text
            key={note}
            style={{ color: tokens.mutedForeground, fontSize: 14, paddingBottom: 8, paddingEnd: 8 }}
          >
            {note}
          </Text>
        ))}
      </GlassSurface>
    </View>
  );
}

function BarButton({
  label,
  ios,
  android,
  disabled,
  onPress,
}: {
  label: string;
  ios: string;
  android: ComponentProps<typeof NativeSymbol>["android"];
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        width: 40,
        height: 44,
        alignItems: "center",
        justifyContent: "center",
        opacity: disabled ? 0.35 : pressed ? 0.6 : 1,
      })}
    >
      <NativeSymbol ios={ios} android={android} size={19} color={mobileTokens().foreground} />
    </Pressable>
  );
}
