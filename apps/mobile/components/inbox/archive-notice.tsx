import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { fontWeight, mobileRadius, typeScale } from "@rakazo/ui-tokens";
import { useSyncExternalStore } from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { errorText } from "../../lib/api/user-error";
import {
  pendingBotDeletions,
  spacesMayShareGroups,
  subscribeBotDeletion,
} from "../../lib/bots/bot-lifecycle";
import { useArchiveNotice } from "../../lib/inbox/archived/archive-notice";
import { useMobileTokens } from "../../lib/native/native";

/** 방금 보관한 대화와 함께 보관된 그룹을 알리고 되돌리게 한다. `bottom`은 목록을 덮는 아래 막대 높이다. */
export function ArchiveNotice({ bottom }: { bottom: number }) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const notice = useArchiveNotice();
  const deletions = useSyncExternalStore(subscribeBotDeletion, pendingBotDeletions);
  if (!notice) return null;
  const { kind, name } = notice;
  const groups = notice.groupIds.length;
  // 봇을 지우는 중에 되돌리면 함께 지워질 그룹이 달라진다. 보관함과 같이 끝날 때까지 막는다.
  const blocked = [...(deletions?.values() ?? [])].some(({ spaceId }) =>
    spacesMayShareGroups(notice.spaceId, spaceId),
  );
  return (
    <View
      accessibilityLiveRegion="polite"
      style={[styles.notice, { bottom: bottom + 12, backgroundColor: tokens.foreground }]}
    >
      <View style={styles.text}>
        <Text numberOfLines={1} style={[styles.title, { color: tokens.background }]}>
          {t`${name} archived`}
        </Text>
        {groups ? (
          <Text style={[styles.detail, { color: tokens.background }]}>
            {t`${plural(groups, { one: "# group was archived too", other: "# groups were archived too" })}`}
          </Text>
        ) : null}
      </View>
      <Pressable
        accessibilityRole="button"
        disabled={blocked}
        onPress={() =>
          void notice
            .undo()
            .catch((error: unknown) =>
              Alert.alert(
                kind === "bot" ? t`Could not restore bot` : t`Could not update chat`,
                errorText(error, t`Try again.`),
              ),
            )
        }
        style={({ pressed }) => [styles.undo, (pressed || blocked) && styles.pressed]}
      >
        <Text style={[styles.undoLabel, { color: tokens.background }]}>{t`Undo`}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  notice: {
    position: "absolute",
    start: 16,
    end: 16,
    flexDirection: "row",
    alignItems: "center",
    borderRadius: mobileRadius.input,
    paddingStart: 16,
    paddingEnd: 4,
    paddingVertical: 4,
  },
  text: { flex: 1, paddingVertical: 8 },
  title: { ...typeScale.body, fontWeight: fontWeight.medium },
  detail: { ...typeScale.secondary, opacity: 0.8 },
  undo: { minHeight: 48, minWidth: 48, justifyContent: "center", paddingHorizontal: 12 },
  undoLabel: { ...typeScale.body, fontWeight: fontWeight.semibold },
  pressed: { opacity: 0.6 },
});
