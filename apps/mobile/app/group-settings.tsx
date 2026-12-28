import { useLingui } from "@lingui/react/macro";
import { GROUP_MEMBER_MAX, GROUP_MEMBER_MIN, GROUP_NAME_MAX_LENGTH } from "@rakazo/contracts";
import { useQuery } from "@tanstack/react-query";
import { Stack, useLocalSearchParams, usePreventRemove, useRouter } from "expo-router";
import { useContext, useEffect, useRef, useState } from "react";
import { Alert, Platform, ScrollView, Text, TextInput } from "react-native";
import { BotMemberPicker } from "../components/bots/bot-member-picker";
import { glassHeaderOptions } from "../components/native/glass-title";
import { NativeActionButton } from "../components/native/native-action-button";
import { LoadFailure } from "../components/ui/load-failure";
import { selectedSpaceId } from "../lib/api/api";
import type { MobileBot, MobileGroup } from "../lib/api/mobile-types";
import { errorText } from "../lib/api/user-error";
import { alertGroupNotDeleted, confirmDeleteGroup, deleteGroup } from "../lib/bots/bot-lifecycle";
import { CallKeyboardContext } from "../lib/calls/call-keyboard-context";
import {
  notifyArchivedChatsChanged,
  onArchivedChatsChanged,
} from "../lib/inbox/archived/archived-chats";
import { useSideInsets } from "../lib/layout/side-insets";
import { announceToScreenReader } from "../lib/native/announce";
import { native, useMobileTokens } from "../lib/native/native";
import { useScreenHeader } from "../lib/navigation/screen-header";
import { useHoldReload } from "../lib/platform/reload-hold";
import { formRead, queryClient, rpcQuery, useSave } from "../lib/query/query";
import type { SettingsTarget } from "../lib/query/settings-target";
import { useChatExport } from "../lib/thread/chat-export";

export default function GroupSettingsScreen() {
  const rootAvoidsKeyboard = useContext(CallKeyboardContext);
  const sideInsets = useSideInsets();
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const router = useRouter();
  const { groupId } = useLocalSearchParams<{ groupId: string }>();
  // The group belongs to the Space it was opened in; its reads and saves stay there.
  const [spaceId] = useState(() => selectedSpaceId() ?? undefined);
  const target: SettingsTarget | undefined = spaceId ? { scope: "space", spaceId } : undefined;
  const groupsQuery = useQuery(formRead(rpcQuery("groups/list", undefined, spaceId)), queryClient);
  const botsQuery = useQuery(formRead(rpcQuery("bots/list", undefined, spaceId)), queryClient);
  const { refetch: refetchGroups } = groupsQuery;
  const { refetch: refetchBots } = botsQuery;
  const [group, setGroup] = useState<MobileGroup | null>(null);
  const [bots, setBots] = useState<MobileBot[]>([]);
  const [name, setName] = useState("");
  const deselected = useRef(new Set<string>());
  // The group as last read, which edits made since are kept over.
  const baseline = useRef<MobileGroup | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [missing, setMissing] = useState(false);
  const readError = groupsQuery.error ?? botsQuery.error;
  const loadError = readError
    ? errorText(readError, t`Could not load group`)
    : missing
      ? t`Group not found`
      : null;

  // A failed read is shown here and read out once, when it appears.
  useEffect(() => {
    if (loadError) announceToScreenReader(loadError);
  }, [loadError]);

  useEffect(
    () =>
      onArchivedChatsChanged(() => {
        // A change in another selected Space is not this group's.
        if ((selectedSpaceId() ?? undefined) !== spaceId) return;
        void refetchGroups();
        void refetchBots();
      }),
    [spaceId, refetchGroups, refetchBots],
  );

  useEffect(() => {
    // Only what this visit read: a copy an earlier one left is not the group as it is now.
    const groups = groupsQuery.isFetchedAfterMount ? groupsQuery.data : undefined;
    const nextBots = botsQuery.isFetchedAfterMount ? botsQuery.data : undefined;
    if (!groups || !nextBots) return;
    const nextGroup = groups.find((row) => row.id === groupId);
    setMissing(!nextGroup);
    if (!nextGroup) {
      baseline.current = null;
      setGroup(null);
      return;
    }
    const ids = new Set([
      ...nextBots.map((bot) => bot.id),
      ...nextGroup.members.map((member) => member.botId),
    ]);
    const previous = baseline.current;
    const previousMembers = new Set(previous?.members.map((member) => member.botId));
    // Another group opened in place starts from its own read, not the previous group's edits.
    const initial = previous?.id !== nextGroup.id;
    if (initial) deselected.current.clear();
    const previousName = previous?.name;
    baseline.current = nextGroup;
    setGroup(nextGroup);
    setName((current) => (initial || current === previousName ? nextGroup.name : current));
    setSelected((current) =>
      initial
        ? nextGroup.members.map((member) => member.botId)
        : [
            ...new Set([
              ...nextGroup.members
                .filter(
                  (member) =>
                    !deselected.current.has(member.botId) &&
                    (!previousMembers.has(member.botId) || current.includes(member.botId)),
                )
                .map((member) => member.botId),
              ...current.filter((id) => !previousMembers.has(id) && ids.has(id)),
            ]),
          ],
    );
    setBots(nextBots.filter((bot) => !bot.archivedAt));
  }, [
    groupsQuery.isFetchedAfterMount,
    groupsQuery.data,
    botsQuery.isFetchedAfterMount,
    botsQuery.data,
    groupId,
  ]);

  // 나가기 확인을 먼저 끄고 다음 그리기에서 화면을 닫는다.
  const [closing, setClosing] = useState<"saved" | "removed" | null>(null);
  useEffect(() => {
    if (closing === "saved") router.back();
    else if (closing === "removed") router.replace("/");
  }, [closing, router]);
  const saving = useSave({
    target,
    save: async (
      input: { groupId: string; name?: string; botIds?: string[]; expectedBotIds?: string[] },
      send,
    ) => {
      if (input.name || input.botIds) await send("groups/update", input);
    },
    onSaved: () => setClosing("saved"),
    // Each failed save is read out, so a repeat of the same failure is heard again.
    // Save sits in the header, so the form's message may be scrolled out of view.
    onFailed: (failure) => Alert.alert(errorText(failure, t`Could not save group`)),
    closesScreen: true,
  });
  const pending = saving.pending;
  const error = saving.error ? errorText(saving.error, t`Could not save group`) : null;
  const removal = useSave({
    target,
    save: async (removedId: string, send) => {
      await deleteGroup(removedId, send);
      notifyArchivedChatsChanged();
    },
    onSaved: () => setClosing("removed"),
    onFailed: alertGroupNotDeleted,
    closesScreen: true,
  });

  // 첫 번째 봇이 그룹 파일을 맡으므로 순서가 바뀐 것도 저장할 변경이다.
  const membersChanged =
    !!group && selected.join(",") !== group.members.map((member) => member.botId).join(",");
  const dirty = !!group && (name.trim() !== group.name || membersChanged);
  const [discarding, setDiscarding] = useState(false);
  useHoldReload(dirty);
  usePreventRemove(dirty && !discarding && !closing, ({ repeat }) => {
    // 저장이나 삭제가 끝나면 화면이 스스로 닫힌다.
    if (pending || removal.pending) return;
    Alert.alert(t`Discard changes?`, undefined, [
      { text: t`Cancel`, style: "cancel" },
      {
        text: t`Discard`,
        style: "destructive",
        onPress: () => {
          setDiscarding(true);
          repeat();
        },
      },
    ]);
  });

  function save() {
    if (!groupId || !group) return;
    const input: {
      groupId: string;
      name?: string;
      botIds?: string[];
      expectedBotIds?: string[];
    } = { groupId };
    if (name.trim() !== group.name) input.name = name.trim();
    if (membersChanged) {
      input.botIds = selected;
      input.expectedBotIds = group.members.map((member) => member.botId);
    }
    saving.run(input);
  }

  useScreenHeader({
    action: {
      label: t`Save`,
      disabled:
        !dirty ||
        !name.trim() ||
        selected.length < GROUP_MEMBER_MIN ||
        selected.length > GROUP_MEMBER_MAX,
      busy: pending,
      onPress: save,
    },
  });

  const exportChat = useChatExport({ groupId }, target);

  function remove() {
    if (groupId && group) confirmDeleteGroup(group, () => removal.run(groupId));
  }

  return (
    <>
      <Stack.Screen options={glassHeaderOptions(t`Group settings`)} />
      <ScrollView
        style={[{ flex: 1, backgroundColor: tokens.background }, sideInsets]}
        contentContainerStyle={{ padding: 24 }}
        automaticallyAdjustKeyboardInsets={!rootAvoidsKeyboard}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
      >
        <Text style={{ color: tokens.mutedForeground, fontSize: 14 }}>{t`Name`}</Text>
        <TextInput
          value={name}
          onChangeText={setName}
          maxLength={GROUP_NAME_MAX_LENGTH}
          placeholder={t`Group name`}
          placeholderTextColor={tokens.mutedForeground}
          returnKeyType="done"
          style={{
            marginTop: 8,
            backgroundColor: native.fill,
            borderRadius: 11,
            padding: 14,
            color: tokens.foreground,
            fontSize: 16,
          }}
        />
        {group ? (
          <BotMemberPicker
            key={group.id}
            bots={bots}
            selected={selected}
            onChange={(next) => {
              for (const id of selected) {
                if (!next.includes(id)) deselected.current.add(id);
              }
              for (const id of next) deselected.current.delete(id);
              setSelected(next);
            }}
            onOpenBot={(bot) =>
              router.push({ pathname: "/bot-profile", params: { botId: bot.id, name: bot.name } })
            }
            disabled={pending}
          />
        ) : null}
        {readError && !error ? (
          <LoadFailure
            message={errorText(readError, t`Could not load group`)}
            onRetry={() => {
              void refetchGroups();
              void refetchBots();
            }}
            style={{ marginTop: 12 }}
          />
        ) : error || loadError ? (
          <Text accessibilityRole="alert" style={{ color: tokens.destructive, marginTop: 12 }}>
            {error ?? loadError}
          </Text>
        ) : null}
        {groupId ? (
          <NativeActionButton
            fill
            prominence="secondary"
            label={t`Pages`}
            onPress={() => router.push({ pathname: "/pages", params: { groupId } })}
            style={{ marginTop: 16 }}
          />
        ) : null}
        {group ? (
          <NativeActionButton
            fill
            prominence="secondary"
            label={exportChat.label}
            busy={exportChat.pending}
            onPress={exportChat.run}
            style={{ marginTop: 16 }}
          />
        ) : null}
        <NativeActionButton
          label={t`Delete group`}
          onPress={remove}
          prominence="destructive"
          // 아이폰의 fill={false}는 폭과 높이를 줄일 뿐 테두리 버튼이 되지 않는다.
          fill={Platform.OS === "ios"}
          style={{ marginTop: 16, alignSelf: "stretch" }}
        />
      </ScrollView>
    </>
  );
}
