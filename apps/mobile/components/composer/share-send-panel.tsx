import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { SpaceBot } from "@rakazo/contracts";
import { mobileRadius, typeScale } from "@rakazo/ui-tokens";
import type { ReactNode } from "react";
import { useState } from "react";
import { ScrollView, Text, TextInput, useWindowDimensions, View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";
import { BotAvatar } from "../bots/bot-avatar";
import { NativeActionButton } from "../native/native-action-button";

/** Everything that was shared, with a note and one button that sends it straight to `bot`. */
export function ShareSendPanel({
  bot,
  spaceName,
  sending,
  onSend,
  children,
}: {
  bot: SpaceBot;
  spaceName?: string;
  sending: boolean;
  onSend: (note: string) => void;
  /** What will be sent, whole; it scrolls inside the panel. */
  children: ReactNode;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const { height } = useWindowDimensions();
  const [note, setNote] = useState("");
  return (
    <View
      style={{
        flexShrink: 1,
        gap: 12,
        padding: 14,
        borderRadius: mobileRadius.group,
        backgroundColor: tokens.card,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <BotAvatar
          color={bot.color}
          avatarSet={bot.avatarSet}
          identity={bot.id}
          size={32}
          status={bot.status}
        />
        <View style={{ flex: 1 }}>
          <Text
            accessibilityRole="header"
            numberOfLines={3}
            style={{ ...typeScale.cardTitle, color: tokens.foreground }}
          >
            {t`Send straight to ${ph({ name: bot.name })}`}
          </Text>
          {spaceName ? (
            <Text style={{ ...typeScale.footnote, color: tokens.mutedForeground }}>
              {spaceName}
            </Text>
          ) : null}
        </View>
      </View>
      <ScrollView
        persistentScrollbar
        style={{ flexGrow: 0, flexShrink: 1, maxHeight: height * 0.3 }}
      >
        {children}
      </ScrollView>
      <TextInput
        accessibilityLabel={t`Add a message (optional)`}
        placeholder={t`Add a message (optional)`}
        placeholderTextColor={tokens.mutedForeground}
        multiline
        editable={!sending}
        value={note}
        onChangeText={setNote}
        style={{
          fontSize: typeScale.body.fontSize,
          maxHeight: height * 0.15,
          paddingHorizontal: 12,
          paddingVertical: 11,
          borderRadius: mobileRadius.input,
          color: tokens.foreground,
          backgroundColor: tokens.background,
        }}
      />
      <NativeActionButton label={t`Send`} busy={sending} onPress={() => onSend(note)} />
    </View>
  );
}
