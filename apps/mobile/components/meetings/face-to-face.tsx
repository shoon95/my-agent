import { useNow } from "@rakazo/chat-ui/hooks";
import type { InterpreterLanguage } from "@rakazo/contracts";
import { INTERPRETER_LANGUAGES } from "@rakazo/contracts";
import { transcriptTime } from "@rakazo/core";
import { mobileRadius, typeScale } from "@rakazo/ui-tokens";
import { useKeepAwake } from "expo-keep-awake";
import { useIsFocused, useRouter } from "expo-router";
import { useLayoutEffect, useRef } from "react";
import type { LayoutChangeEvent, ScrollViewInstance } from "react-native";
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { mobileTokens } from "../../lib/appearance/appearance";
import { useCallActive } from "../../lib/calls/call-session";
import { getActiveUiLocale } from "../../lib/i18n/i18n";
import { useFloatingHeaderInset } from "../../lib/layout/floating-header";
import { useSideInsets } from "../../lib/layout/side-insets";
import type { Side, Talk } from "../../lib/meetings/face-to-face";
import { halfOf, linesOf, newsOf, TURN_MS, useFaceToFace } from "../../lib/meetings/face-to-face";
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
export function FaceToFace({ spaceId }: { spaceId?: string }) {
  const styles = useThemedStyles(createStyles);
  const sideInsets = useSideInsets();
  const inset = { paddingTop: useFloatingHeaderInset(), paddingBottom: useSafeAreaInsets().bottom };
  // The screen is held upright, which a tablet, a foldable or a shared screen can ignore. On one
  // too low to read a half above the other, they sit side by side.
  const beside = useWindowDimensions().height < 560;
  const focused = useIsFocused();
  const call = useCallActive();
  const noVoice = useScreenQuery(rpcQuery("voice/status", {}, spaceId)).data?.transcribe === false;
  const blocked = call ? "call" : noVoice ? "voice" : focused ? undefined : "away";
  const talk = useFaceToFace(startingLanguages(), blocked, spaceId);
  useScreenHeader({ title: INTERPRETER_PHRASES[talk.languages.mine].title });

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

type Place = { news?: ReturnType<typeof newsOf>; top?: number; content: number; view: number };

function Half({ side, talk }: { side: Side; talk: Talk }) {
  const router = useRouter();
  const styles = useThemedStyles(createStyles);
  const scroll = useRef<ScrollViewInstance>(null);
  const { language, words, reason, alert, settings, busy, since, disabled } = halfOf(talk, side);
  const now = useNow(since === undefined ? null : 1000);
  // The clock is behind until its first tick.
  const left = since === undefined ? undefined : Math.min(TURN_MS, since + TURN_MS - now);

  // What is new is shown from its top, as a long turn is read from its beginning. Any other change,
  // or scrolling away from it, leaves the reader where they are.
  const seen = useRef(talk);
  const place = useRef<Place>({ content: 0, view: 0 });
  // A turn that keeps its size is not laid out again. An alert is new each time, so it always is.
  const tops = useRef(new Map<Place["news"], number>());
  useLayoutEffect(() => {
    const news = newsOf(side, seen.current, talk);
    show({ news, top: tops.current.get(news) });
    seen.current = talk;
  }, [talk.turns, reason]);
  function show(changed: Partial<Place>) {
    const { top, content, view } = Object.assign(place.current, changed);
    // Not laid out yet, or nothing new.
    if (top === undefined) return;
    // iOS scrolls past the end when asked to.
    scroll.current?.scrollTo({ y: Math.max(0, Math.min(top, content - view)), animated: false });
  }
  function placed(item: Place["news"], { nativeEvent }: LayoutChangeEvent) {
    if (item !== "alert") tops.current.set(item, nativeEvent.layout.y);
    if (item === place.current.news) show({ top: nativeEvent.layout.y });
  }

  return (
    <View style={[styles.half, side === "theirs" && styles.turned]}>
      <SegmentedPills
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
          {words.notice}
        </Text>
        {talk.turns.map((turn) => {
          const own = turn.side === side;
          // Large in the reader's own language, with the other person's under it.
          const { read, other } = linesOf(turn, side, language);
          return (
            <View
              key={turn.id}
              onLayout={(event) => placed(turn.id, event)}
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
                  onPress={() => talk.retry(turn)}
                />
              ) : null}
            </View>
          );
        })}
        {alert ? (
          <Text
            key={reason}
            onLayout={(event) => placed("alert", event)}
            accessibilityRole="alert"
            accessibilityLanguage={language}
            style={[styles.alert, talk.expired && styles.quiet]}
          >
            {alert}
          </Text>
        ) : null}
        {settings ? (
          <NativeActionButton
            prominence="secondary"
            label={words.connect}
            onPress={() => router.push(settings)}
          />
        ) : null}
      </ScrollView>
      {talk.expired ? (
        <NativeActionButton label={words.resume} onPress={talk.resume} />
      ) : left !== undefined ? (
        <NativeActionButton
          label={`${words.finish} ${transcriptTime(left)}`}
          accessibilityLabel={words.finish}
          icon={{ ios: "stop.fill", android: "stop" }}
          onPress={talk.finish}
        />
      ) : (
        <NativeActionButton
          label={words.speak}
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
