import { useLingui } from "@lingui/react/macro";
import type { PendingApproval } from "@rakazo/contracts";
import { fontWeight, typeScale } from "@rakazo/ui-tokens";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { Pressable, SectionList, StyleSheet, Text, View } from "react-native";
import { useLiveStream } from "../../lib/api/roster-signals";
import { errorText } from "../../lib/api/user-error";
import { formatActivityRelativeTime } from "../../lib/inbox/activity";
import {
  answerPendingApproval,
  pendingApprovalCount,
  pendingApprovalHref,
  pendingApprovalTarget,
  useCardsMoved,
  usePendingApprovals,
} from "../../lib/inbox/pending-approvals";
import { useSideInsets } from "../../lib/layout/side-insets";
import { native, useThemedStyles } from "../../lib/native/native";
import { useScreenHeader } from "../../lib/navigation/screen-header";
import { queryClient, rpcQuery } from "../../lib/query/query";
import { BotAvatar } from "../bots/bot-avatar";
import { NativeSymbol } from "../native/native-symbol";
import { MessageBubble } from "../thread/message-bubble";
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
  useScreenHeader({ title: t`Approvals` });
  // An answer given on another device takes its card off this list.
  useLiveStream(true);
  const { waiting, expired } = list.data ?? {};
  const sections = [
    { title: "", data: waiting?.cards ?? [], more: waiting?.more },
    { title: t`Expired`, data: expired?.cards ?? [], more: expired?.more },
  ].filter(({ data }) => data.length > 0);
  const moved = useCardsMoved(
    sections.map(({ title, data }) => [title, ...data.map(({ message }) => message.id)]).join(),
  );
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
  return (
    <SectionList
      style={[styles.screen, sideInsets]}
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      stickySectionHeadersEnabled={false}
      sections={sections}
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
        <ApprovalCard item={item} viewerId={me.data?.userId} moved={moved} />
      )}
      renderSectionFooter={({ section: { more: count } }) =>
        count ? <Text style={[styles.muted, styles.more]}>{t`${count} more`}</Text> : null
      }
    />
  );
}

/** One card as its chat shows it, under a line that says whose it is and opens it there. */
function ApprovalCard({
  item,
  viewerId,
  moved,
}: {
  item: PendingApproval;
  viewerId?: string;
  moved: boolean;
}) {
  const styles = useThemedStyles(createStyles);
  const router = useRouter();
  const { bot, chat, message } = item;
  const place = chat.kind === "bot" ? undefined : chat.name;
  const time = formatActivityRelativeTime(message.createdAt);
  const href = pendingApprovalHref(item);
  return (
    <View style={styles.item} pointerEvents={moved ? "none" : "auto"}>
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
        {href ? <Chevron /> : null}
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
    entry: { gap: 12, paddingHorizontal: 20 },
    entryTitle: { flex: 1, color: native.label, ...typeScale.body },
  });
}
