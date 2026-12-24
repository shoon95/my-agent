import { useLingui } from "@lingui/react/macro";
import { useCardsMoved } from "@rakazo/chat-ui/hooks";
import type { PendingApproval } from "@rakazo/contracts";
import { fontWeight, typeScale } from "@rakazo/ui-tokens";
import { useQuery } from "@tanstack/react-query";
import { useIsFocused, useRouter } from "expo-router";
import type { ReactNode } from "react";
import { useState } from "react";
import { Pressable, SectionList, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLiveStream } from "../../lib/api/roster-signals";
import { errorText } from "../../lib/api/user-error";
import { formatActivityRelativeTime } from "../../lib/inbox/activity";
import {
  answerLabel,
  approvalText,
  useApprovalSelection,
} from "../../lib/inbox/approval-selection";
import {
  answerPendingApproval,
  pendingApprovalCount,
  pendingApprovalHref,
  pendingApprovalTarget,
  usePendingApprovals,
} from "../../lib/inbox/pending-approvals";
import { useSideInsets } from "../../lib/layout/side-insets";
import { native, useThemedStyles } from "../../lib/native/native";
import { useScreenHeader } from "../../lib/navigation/screen-header";
import { useAllowedRunRequests } from "../../lib/personal-calendar/use-device-calendar";
import { queryClient, rpcQuery } from "../../lib/query/query";
import { AnswersHiddenContext } from "../../lib/thread/thread-read-only";
import { BotAvatar } from "../bots/bot-avatar";
import { NativeSymbol } from "../native/native-symbol";
import { MessageBubble } from "../thread/message-bubble";
import { SelectionBarButton, SelectionBarFrame } from "../thread/selection-bar";
import { EmptyState } from "../ui/empty-state";
import { LoadFailure } from "../ui/load-failure";
import { LoadingIndicator } from "../ui/loading-indicator";
import { Chevron } from "../ui/row-accessories";

const ignore = () => undefined;

/** The way from the chat list to every approval, while there is one. */
export function PendingApprovalsRow() {
  const { t } = useLingui();
  const router = useRouter();
  const styles = useThemedStyles(createStyles);
  const count = pendingApprovalCount(usePendingApprovals().data);
  if (count === undefined) return null;
  const title = t`Approvals`;
  // The number is what still waits for an answer; missed ones alone say so in words.
  const value = count ? String(count) : t`Expired`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${value}`}
      onPress={() => router.push("/pending-approvals")}
      style={({ pressed }) => [styles.row, styles.entry, pressed && styles.pressed]}
    >
      <NativeSymbol
        ios="checkmark.shield"
        android="shield-checkmark-outline"
        size={20}
        color={native.label}
      />
      <Text style={styles.entryTitle}>{title}</Text>
      <Text style={styles.muted}>{value}</Text>
      <Chevron />
    </Pressable>
  );
}

export function PendingApprovalsScreen() {
  const { t } = useLingui();
  const styles = useThemedStyles(createStyles);
  const sideInsets = useSideInsets();
  const list = usePendingApprovals();
  const me = useQuery(rpcQuery("me"), queryClient);
  const { bottom } = useSafeAreaInsets();
  const [barHeight, setBarHeight] = useState(0);
  const { waiting, expired } = list.data ?? {};
  const selection = useApprovalSelection(waiting?.cards ?? []);
  const { picking, chosen, pending } = selection;
  useScreenHeader({
    title: t`Approvals`,
    action: picking
      ? { label: t`All`, onPress: selection.toggleAll, prominence: "secondary", disabled: pending }
      : selection.canPick
        ? { label: t`Select`, onPress: selection.start, prominence: "secondary" }
        : null,
  });
  // An answer given on another device takes its card off this list.
  useLiveStream(true);
  // What is allowed here can need the phone itself, as an event in its calendar does.
  useAllowedRunRequests(useIsFocused());
  const sections = [
    { title: "", data: waiting?.cards ?? [], more: waiting?.more },
    { title: t`Expired`, data: expired?.cards ?? [], more: expired?.more },
  ].filter(({ data }) => data.length > 0);
  const order = sections.map(({ title, data }) => [
    title,
    ...data.map(({ message }) => message.id),
  ]);
  // The end of picking brings the buttons back, where a second tap on Cancel could press one.
  const moved = useCardsMoved([...order, ...(picking ? ["picking"] : [])].join());
  if (!list.data) {
    return (
      <View style={styles.centered}>
        {list.isError ? (
          <LoadFailure
            centered
            message={errorText(list.error)}
            onRetry={() => void list.refetch()}
          />
        ) : (
          <LoadingIndicator />
        )}
      </View>
    );
  }
  const cards = (
    <SectionList
      style={[styles.screen, sideInsets]}
      contentContainerStyle={[
        styles.content,
        picking && { paddingBottom: barHeight + bottom + 24 },
      ]}
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      stickySectionHeadersEnabled={false}
      sections={picking ? sections.slice(0, 1) : sections}
      keyExtractor={({ message }) => message.id}
      ListEmptyComponent={<EmptyState message={t`Nothing is waiting on you here.`} />}
      renderSectionHeader={({ section: { title } }) =>
        title ? (
          <Text accessibilityRole="header" style={styles.heading}>
            {title}
          </Text>
        ) : null
      }
      renderItem={({ item }) => (
        <Pickable
          item={item}
          picked={
            picking ? chosen.some(({ message }) => message.id === item.message.id) : undefined
          }
          still={moved || pending}
          onPress={() => selection.toggle(item.message.id)}
        >
          <ApprovalCard
            item={item}
            viewerId={me.data?.userId}
            moved={moved || picking}
            picking={picking}
          />
        </Pickable>
      )}
      renderSectionFooter={({ section: { more: count } }) =>
        count ? <Text style={[styles.muted, styles.more]}>{t`${count} more`}</Text> : null
      }
    />
  );
  return (
    <>
      {cards}
      {picking ? (
        <View
          pointerEvents="box-none"
          onLayout={({ nativeEvent }) => setBarHeight(nativeEvent.layout.height)}
          style={[styles.bar, sideInsets, { bottom: bottom + 8 }]}
        >
          <SelectionBarFrame
            count={chosen.length}
            busy={pending}
            onCancel={selection.cancel}
            style={styles.barWraps}
          >
            {(["allow", "deny"] as const).map((answer) => (
              <SelectionBarButton
                key={answer}
                label={answerLabel(answer)}
                strong={answer === "deny"}
                disabled={moved || pending || !chosen.length}
                onPress={() => selection.answer(answer)}
              />
            ))}
          </SelectionBarFrame>
        </View>
      ) : null}
    </>
  );
}

/** While cards are being picked, the whole card is one checkbox and draws no buttons of its own. */
function Pickable({
  item,
  picked,
  still,
  onPress,
  children,
}: {
  item: PendingApproval;
  /** Left out while no cards are being picked. */
  picked?: boolean;
  still: boolean;
  onPress: () => void;
  children: ReactNode;
}) {
  const styles = useThemedStyles(createStyles);
  const picking = picked !== undefined;
  return (
    <View style={picking && styles.pickable}>
      <AnswersHiddenContext value={picking}>{children}</AnswersHiddenContext>
      {picking ? (
        <Pressable
          accessibilityRole="checkbox"
          accessibilityLabel={approvalText(item)}
          accessibilityState={{ checked: picked }}
          disabled={still}
          onPress={onPress}
          style={StyleSheet.absoluteFill}
        >
          <View style={styles.mark}>
            <NativeSymbol
              ios={picked ? "checkmark.circle.fill" : "circle"}
              android={picked ? "checkmark-circle" : "ellipse-outline"}
              size={22}
              color={picked ? native.label : native.secondaryLabel}
            />
          </View>
        </Pressable>
      ) : null}
    </View>
  );
}

/** One card as its chat shows it, under a line that says whose it is and opens it there. */
function ApprovalCard({
  item,
  viewerId,
  moved,
  picking,
}: {
  item: PendingApproval;
  viewerId?: string;
  moved: boolean;
  picking: boolean;
}) {
  const styles = useThemedStyles(createStyles);
  const router = useRouter();
  const { bot, chat, message } = item;
  const place = chat.kind === "bot" ? undefined : chat.name;
  const time = formatActivityRelativeTime(message.createdAt);
  const href = pendingApprovalHref(item);
  return (
    <View
      style={styles.item}
      pointerEvents={moved ? "none" : "auto"}
      importantForAccessibility={picking ? "no-hide-descendants" : undefined}
      accessibilityElementsHidden={picking}
    >
      <Pressable
        accessibilityRole={href && "button"}
        accessibilityLabel={[bot.name, place, time].filter(Boolean).join(", ")}
        disabled={!href}
        onPress={() => href && router.push(href)}
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      >
        <BotAvatar
          identity={bot.id}
          color={bot.color}
          avatarSet={bot.avatarSet}
          size={28}
          motion="lazy"
        />
        <View style={styles.names}>
          <Text style={styles.name}>{bot.name}</Text>
          {place ? <Text style={styles.muted}>{place}</Text> : null}
        </View>
        <Text style={styles.muted}>{time}</Text>
        {href && !picking ? <Chevron /> : null}
      </Pressable>
      <MessageBubble
        botId={bot.id}
        groupId={chat.kind === "group" ? chat.groupId : undefined}
        approvalTarget={pendingApprovalTarget(item)}
        message={message}
        bots={[]}
        showBotSenderName={false}
        canAnswer
        canDismiss={false}
        viewerId={viewerId}
        onAnswer={(_, answer) => answerPendingApproval(item, answer)}
        onOpenBot={ignore}
        onOpenComputer={ignore}
        onPreviewFile={ignore}
        onPreviewImage={ignore}
        onOpenPeerChat={ignore}
        actionProps={{}}
      />
    </View>
  );
}

function createStyles() {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: native.page },
    centered: { flex: 1, justifyContent: "center", padding: 24, backgroundColor: native.page },
    content: { paddingHorizontal: 16, paddingBottom: 32 },
    heading: {
      color: native.secondaryLabel,
      paddingTop: 20,
      ...typeScale.secondary,
      fontWeight: fontWeight.medium,
    },
    item: { paddingTop: 8, paddingBottom: 12, gap: 4 },
    row: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 48 },
    pressed: { backgroundColor: native.fillPressed },
    names: { flex: 1, flexDirection: "row", flexWrap: "wrap", columnGap: 8, alignItems: "center" },
    name: { color: native.label, ...typeScale.body, fontWeight: fontWeight.medium },
    muted: { color: native.secondaryLabel, ...typeScale.secondary },
    more: { paddingVertical: 8, textAlign: "center" },
    pickable: { paddingStart: 34 },
    // Beside the bot's name.
    mark: { position: "absolute", start: 0, top: 8, height: 48, justifyContent: "center" },
    bar: { position: "absolute", start: 16, end: 16 },
    // Larger text takes a second line instead of running off the bar.
    barWraps: { flexWrap: "wrap" },
    entry: { gap: 12, paddingHorizontal: 20 },
    entryTitle: { flex: 1, color: native.label, ...typeScale.body },
  });
}
