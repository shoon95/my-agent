import { useNow } from "@rakazo/chat-ui/hooks";
import type { MeetingBot } from "@rakazo/chat-ui/in-person-meeting";
import type { InterpreterLanguage } from "@rakazo/contracts";
import { INTERPRETER_LANGUAGES } from "@rakazo/contracts";
import { transcriptTime } from "@rakazo/core";
import { mobileRadius, typeScale } from "@rakazo/ui-tokens";
import { useKeepAwake } from "expo-keep-awake";
import { useIsFocused, useRouter } from "expo-router";
import { useRef } from "react";
import type { AlertButton, ScrollViewInstance } from "react-native";
import { Alert, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { mobileTokens } from "../../lib/appearance/appearance";
import { useCallActive } from "../../lib/calls/call-session";
import { getActiveUiLocale } from "../../lib/i18n/i18n";
import { useFloatingHeaderInset } from "../../lib/layout/floating-header";
import { useSideInsets } from "../../lib/layout/side-insets";
import type { Side, Talk } from "../../lib/meetings/face-to-face";
import {
  halfOf,
  linesOf,
  TURN_MS,
  useFaceToFace,
  useReadingPlace,
} from "../../lib/meetings/face-to-face";
import { keepQuestion } from "../../lib/meetings/face-to-face-keep";
import { INTERPRETER_PHRASES } from "../../lib/meetings/interpreter-phrases";
import { useThemedStyles } from "../../lib/native/native";
import { useScreenHeader } from "../../lib/navigation/screen-header";
import { rpcQuery } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { NativeActionButton } from "../native/native-action-button";
import { SegmentedPills } from "../native/segmented-pills";

const LANGUAGES = (Object.entries(INTERPRETER_LANGUAGES) as [InterpreterLanguage, string][]).map(
  ([value, label]) => ({ value, label }),
);

function startingLanguages(): Record<Side, InterpreterLanguage> {
  const mine = LANGUAGES.find(({ value }) => value === getActiveUiLocale())?.value ?? "en";
  return { mine, theirs: mine === "en" ? "ko" : "en" };
}

/** One phone between two people. The far half is the near half turned around to face the other. */
export function FaceToFace({ bot }: { bot?: MeetingBot }) {
  const router = useRouter();
  const styles = useThemedStyles(createStyles);
  const sideInsets = useSideInsets();
  const inset = { paddingTop: useFloatingHeaderInset(), paddingBottom: useSafeAreaInsets().bottom };
  // The screen is held upright, which a tablet, a foldable or a shared screen can ignore. On one
  // too low to read a half above the other, they sit side by side.
  const beside = useWindowDimensions().height < 560;
  const focused = useIsFocused();
  const call = useCallActive();
  const noVoice =
    useScreenQuery(rpcQuery("voice/status", {}, bot?.spaceId)).data?.transcribe === false;
  const blocked = call ? "call" : noVoice ? "voice" : focused ? undefined : "away";
  const talk = useFaceToFace(startingLanguages(), blocked, bot, {
    close: focused ? () => router.back() : undefined,
    tell: (title, why, again) => Alert.alert(title, why, again && choices(again)),
  });
  const { title, keep, cancel } = INTERPRETER_PHRASES[talk.languages.mine];
  const question = keepQuestion(talk);
  const choices = (onPress: () => void): AlertButton[] => [
    { text: cancel, style: "cancel" },
    { text: keep, onPress },
  ];
  const confirm = () => Alert.alert(keep, question?.text, choices(talk.keep));
  useScreenHeader({
    title,
    action: question ? { label: keep, disabled: !question.ready, onPress: confirm } : null,
  });

  return (
    <View style={[styles.screen, beside && styles.beside, sideInsets, inset]}>
      {talk.expired ? null : <KeepAwake />}
      <Half side="theirs" talk={talk} />
      <View style={styles.divider} />
      <Half side="mine" talk={talk} />
    </View>
  );
}

function KeepAwake() {
  useKeepAwake("rakazo-face-to-face");
  return null;
}

function Half({ side, talk }: { side: Side; talk: Talk }) {
  const router = useRouter();
  const styles = useThemedStyles(createStyles);
  const scroll = useRef<ScrollViewInstance>(null);
  const half = halfOf(talk, side);
  const { language, words, notice, barred, reason, alert, settings } = half;
  const { busy, since, disabled, keeping } = half;
  const now = useNow(since === undefined ? null : 1000);
  // The clock is behind until its first tick.
  const left = since === undefined ? undefined : Math.min(TURN_MS, since + TURN_MS - now);

  const { show, placed } = useReadingPlace(side, talk, (y) =>
    scroll.current?.scrollTo({ y, animated: false }),
  );

  const connect = settings ? (
    <NativeActionButton
      prominence="secondary"
      label={words.connect}
      disabled={keeping}
      onPress={() => router.push(settings)}
    />
  ) : null;

  return (
    <View style={[styles.half, side === "theirs" && styles.turned]}>
      <SegmentedPills
        wrap
        accessibilityLabel={INTERPRETER_LANGUAGES[language]}
        value={language}
        onChange={(next) => talk.choose(side, next)}
        options={LANGUAGES}
        disabled={Boolean(talk.speaking)}
      />
      <ScrollView
        ref={scroll}
        contentContainerStyle={styles.talk}
        onLayout={({ nativeEvent }) => show({ view: nativeEvent.layout.height })}
        onContentSizeChange={(_, content) => show({ content })}
        onScrollBeginDrag={() => show({ news: undefined, top: undefined })}
      >
        <Text accessibilityLanguage={language} style={styles.quiet}>
          {notice}
        </Text>
        {talk.turns.map((turn) => {
          const own = turn.side === side;
          // Large in the reader's own language, with the other person's under it.
          const { read, other } = linesOf(turn, side, language);
          return (
            <View
              key={turn.id}
              onLayout={({ nativeEvent }) => placed(turn.id, nativeEvent.layout.y)}
              style={[styles.said, own && styles.own]}
            >
              <Text
                accessibilityLanguage={read.language}
                accessibilityLabel={`${own ? words.me : words.them}: ${read.text}`}
                accessibilityLiveRegion={own ? "none" : "polite"}
                style={read.said ? styles.read : styles.quiet}
              >
                {read.text}
              </Text>
              {turn.text ? (
                <Text accessibilityLanguage={other.language} style={styles.quiet}>
                  {other.text}
                </Text>
              ) : null}
              {turn.failed ? (
                <NativeActionButton
                  prominence="secondary"
                  size="compact"
                  fill={false}
                  label={words.retry}
                  disabled={keeping}
                  onPress={() => talk.retry(turn)}
                />
              ) : null}
            </View>
          );
        })}
        {alert ? (
          <Text
            key={reason}
            onLayout={({ nativeEvent }) => placed("alert", nativeEvent.layout.y)}
            accessibilityRole="alert"
            // 안드로이드에서 alert는 종류만 알린다. 뜨자마자 낭독기가 읽게 하는 것은 이 값이다.
            accessibilityLiveRegion="polite"
            accessibilityLanguage={language}
            style={[styles.alert, reason === "kept" && styles.quiet]}
          >
            {alert}
          </Text>
        ) : null}
        {barred ? null : connect}
      </ScrollView>
      {barred ? (
        <Text
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          accessibilityLanguage={language}
          style={[styles.alert, talk.expired && styles.quiet]}
        >
          {barred}
        </Text>
      ) : null}
      {talk.expired ? (
        <NativeActionButton label={words.resume} onPress={talk.resume} />
      ) : barred ? (
        // A speak button that cannot be pressed would take the room of the reason why.
        connect
      ) : left !== undefined ? (
        <NativeActionButton
          label={`${words.finish} ${transcriptTime(left)}`}
          accessibilityLabel={words.finish}
          icon={{ ios: "stop.fill", android: "stop" }}
          onPress={talk.finish}
        />
      ) : (
        <NativeActionButton
          label={keeping ? words.keeping : words.speak}
          icon={{ ios: "mic.fill", android: "mic" }}
          busy={busy}
          disabled={disabled}
          onPress={() => void talk.speak(side)}
        />
      )}
    </View>
  );
}

function createStyles() {
  const tokens = mobileTokens();
  const hairline = StyleSheet.hairlineWidth;
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: tokens.background },
    beside: { flexDirection: "row" },
    half: { flex: 1, padding: 16, gap: 12 },
    turned: { transform: [{ rotate: "180deg" }] },
    divider: { minWidth: hairline, minHeight: hairline, backgroundColor: tokens.border },
    talk: { gap: 12 },
    said: { alignSelf: "flex-start", gap: 4, maxWidth: "90%" },
    own: {
      alignSelf: "flex-end",
      backgroundColor: tokens.muted,
      borderRadius: mobileRadius.card,
      paddingHorizontal: 14,
      paddingVertical: 10,
    },
    read: { ...typeScale.title, color: tokens.foreground },
    quiet: { ...typeScale.secondary, color: tokens.mutedForeground },
    alert: { ...typeScale.secondary, color: tokens.destructive },
  });
}
