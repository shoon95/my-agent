import { useLingui } from "@lingui/react/macro";
import type { BotAvatarSet } from "@rakazo/contracts";
import { BOT_NAME_MAX_LENGTH, memberLimits, resolveBotAvatarSet } from "@rakazo/contracts";
import {
  existingBotsForSpace,
  newBotLook,
  newBotLookInput,
  newBotModelInput,
  newBotPreviewIdentity,
  ORGANIC_PREVIEW_IDENTITIES,
  reseedBotLook,
} from "@rakazo/core";
import type { NativeStackNavigationProp } from "expo-router";
import { Stack, useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import { useContext, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, BackHandler, ScrollView, Text, TextInput, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BotAvatar } from "../components/bots/bot-avatar";
import { BotLookPicker } from "../components/bots/bot-look-picker";
import { NEW_BOT_DEFAULT_MODEL, NewBotModel } from "../components/bots/new-bot-model";
import { NativeActionButton } from "../components/native/native-action-button";
import { cancelHeaderOptions } from "../components/native/sheet-header";
import { MenuPicker } from "../components/ui/menu-picker";
import { selectedSpaceId } from "../lib/api/api";
import { errorText } from "../lib/api/user-error";
import { CallKeyboardContext } from "../lib/calls/call-keyboard-context";
import type { InboxBotOutcome } from "../lib/inbox/create-inbox-bot";
import { askForModelBeforeFirstBot, createInboxBot } from "../lib/inbox/create-inbox-bot";
import { openChatFromInbox } from "../lib/inbox/inbox-changes";
import { useCreationSpace } from "../lib/inbox/use-creation-space";
import { useSideInsets } from "../lib/layout/side-insets";
import { native, useMobileTokens } from "../lib/native/native";
import { accountRpcQuery, queryClient, rpcQuery, useSave } from "../lib/query/query";
import { useScreenQuery } from "../lib/query/screen-query";

type NewBotParams = {
  spaceId?: string;
  avatarSet?: BotAvatarSet;
  /** The pick made on the model list, which returns here with it. */
  model?: string;
};
type NewBotInput = Parameters<typeof createInboxBot>[0]["input"];

/** Names a new bot and picks its look before creating it, as web's New bot dialog does. */
export default function NewBot() {
  const call = useContext(CallKeyboardContext);
  const sideInsets = useSideInsets();
  const insets = useSafeAreaInsets();
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const router = useRouter();
  const navigation = useNavigation<NativeStackNavigationProp<{ "new-bot": NewBotParams }>>();
  const params = useLocalSearchParams<NewBotParams>();
  // The account's set: the server gives it to the new bot, so the preview draws it too. Home's
  // copy can predate a change in Account settings, so the current one replaces it.
  const meRead = useScreenQuery(accountRpcQuery("me"));
  const currentSet = meRead.data ? resolveBotAvatarSet(meRead.data.botAvatarSet) : undefined;
  const avatarSet = currentSet ?? resolveBotAvatarSet(params.avatarSet);
  const { spaces, spaceId, setSpaceId, spacesReady, targetMissing, loading } = useCreationSpace(
    params.spaceId,
  );
  const { botsLocked } = memberLimits(
    useScreenQuery(rpcQuery("spacePolicy/get", undefined, spaceId)).data,
  );
  const [name, setName] = useState("");
  // A model belongs to its Space's connections, so another Space starts on its own default again.
  const [model, setModel] = useState({ spaceId, key: "" });
  const modelKey = model.spaceId === spaceId ? model.key : "";
  // Taken once and cleared, so the same pick made on the list again still counts.
  useEffect(() => {
    if (params.model === undefined) return;
    navigation.setParams({ model: undefined });
    const key = params.model === NEW_BOT_DEFAULT_MODEL ? "" : params.model;
    setModel({ spaceId: params.spaceId, key });
  }, [navigation, params.model, params.spaceId]);
  const targetBots = existingBotsForSpace(
    spaceId,
    spaces,
    queryClient.getQueryData(rpcQuery("bots/list", undefined, spaceId).queryKey),
  );
  const [look, setLook] = useState(() => newBotLook(targetBots));
  const userPickedLook = useRef(false);
  const lookSpace = useRef(spaceId);
  const hadBots = useRef(targetBots.length > 0);
  useEffect(() => {
    if (userPickedLook.current) return;
    const spaceChanged = spaceId !== lookSpace.current;
    const botsArrived = !hadBots.current && targetBots.length > 0;
    if (!spaceChanged && !botsArrived) return;
    lookSpace.current = spaceId;
    hadBots.current = targetBots.length > 0;
    setLook((current) => reseedBotLook(current, targetBots));
  }, [spaceId, targetBots]);
  // Once the screen is gone, a creation still in flight must not open the chat.
  const gone = useRef(false);
  // Set with the Create tap: the header's Cancel can still be the one rendered before it.
  const started = useRef(false);
  // Create waits for the check made as the screen opened, so the model prompt shows once.
  const modelCheck = useRef<Promise<boolean>>(Promise.resolve(false));
  const trimmed = name.trim();
  const identity = newBotPreviewIdentity(avatarSet, look);
  const appearance = newBotLookInput(avatarSet, look);
  // The Space the bot is created in, kept from the Create tap so a later switch leaves it shown.
  const tappedIn = useRef<string | undefined>(undefined);
  const createdIn = tappedIn.current ?? spaceId ?? selectedSpaceId() ?? undefined;
  const creation = useSave({
    // The bot's onboarding and focus prompt still reach its Space after another is selected.
    target: createdIn ? { scope: "space", spaceId: createdIn } : undefined,
    save: async (input: NewBotInput, send): Promise<InboxBotOutcome | "asked"> => {
      let outcome: InboxBotOutcome | "asked" | undefined;
      try {
        // That check is asking for a model and closing the screen.
        outcome = (await modelCheck.current)
          ? "asked"
          : await createInboxBot({
              input,
              openChat: (href) => {
                if (gone.current) return;
                router.dismiss();
                if (!openChatFromInbox(href)) router.push(href);
              },
              send,
              // The chat opens in the Space the bot was written to.
              spaceId: createdIn,
            });
        return outcome;
      } finally {
        // Cleared here, not in onFailed, which a save no longer shown skips.
        if (outcome !== "created") started.current = false;
        // A failed create is tried again in the Space selected then.
        if (outcome === undefined) tappedIn.current = undefined;
      }
    },
    // A model is needed first, or the account or space changed: nothing is left to do here.
    onSaved: (outcome) => {
      if (outcome === "needsModel" || outcome === "stale") router.back();
    },
    closesScreen: true,
  });
  const pending = creation.pending;
  const failure = creation.error;
  const error =
    targetMissing && !loading
      ? t`Could not switch spaces`
      : failure
        ? errorText(failure, t`Could not create bot`)
        : null;

  // Create keeps focus after a failure, so speak it. A retry that fails again is a new Error.
  useEffect(() => {
    if (error) AccessibilityInfo.announceForAccessibility(error);
  }, [failure, error]);

  useEffect(
    () => () => {
      gone.current = true;
    },
    [],
  );

  useEffect(() => {
    // Wait for the space list to reconcile the selection, so the check targets the form's space.
    if (loading || targetMissing) return;
    if (spaces.length > 0 && !spaces.some((space) => space.id === spaceId)) {
      return;
    }
    let cancelled = false;
    // A first bot needs a model; ask before the form is filled in rather than after.
    modelCheck.current = askForModelBeforeFirstBot(spaceId, () => !cancelled && !gone.current);
    void modelCheck.current.then((asked) => {
      if (asked && !cancelled && !gone.current) router.back();
    });
    return () => {
      cancelled = true;
    };
  }, [spaceId, spaces, loading, router, targetMissing]);

  // Android's Back would close the screen mid-create, like the Cancel it replaces.
  useEffect(() => {
    if (!pending) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => true);
    return () => subscription.remove();
  }, [pending]);

  function create() {
    if (!trimmed || !spacesReady || botsLocked) return;
    started.current = true;
    tappedIn.current = createdIn;
    creation.run({ name: trimmed, ...appearance, ...newBotModelInput(modelKey) });
  }

  return (
    <>
      <Stack.Screen
        options={{
          ...cancelHeaderOptions(t`Cancel`, () => {
            if (!started.current) router.back();
          }),
          gestureEnabled: !pending,
        }}
      />
      {/* 이름 칸이 처음부터 자판을 띄우므로, 만들기 버튼은 자판 바로 위에 늘 보이게 둔다. */}
      <KeyboardAvoidingView
        enabled={!call}
        behavior="padding"
        automaticOffset
        style={{ flex: 1, backgroundColor: tokens.background }}
      >
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          style={[{ flex: 1 }, sideInsets]}
          contentContainerStyle={{ padding: 24 }}
          keyboardShouldPersistTaps="handled"
        >
          <View style={{ alignItems: "center", marginTop: 8, marginBottom: 24 }}>
            <BotAvatar
              color={appearance.color}
              identity={identity}
              avatarSet={avatarSet}
              size={96}
            />
          </View>
          {spaces.length > 1 ? (
            <View style={{ marginBottom: 20 }}>
              <MenuPicker
                label={t`Space`}
                choices={spaces.map((space) => ({ key: space.id, label: space.name }))}
                value={spaceId ?? ""}
                onChange={setSpaceId}
                disabled={pending}
              />
            </View>
          ) : null}
          <TextInput
            autoFocus
            accessibilityLabel={t`Name`}
            value={name}
            onChangeText={setName}
            maxLength={BOT_NAME_MAX_LENGTH}
            autoCapitalize="words"
            autoCorrect={false}
            editable={!pending}
            placeholder={t`Name your Bot`}
            placeholderTextColor={tokens.mutedForeground}
            returnKeyType="done"
            onSubmitEditing={create}
            style={{
              height: 56,
              borderRadius: 11,
              backgroundColor: native.fill,
              color: tokens.foreground,
              fontSize: 22,
              fontWeight: "600",
              textAlign: "center",
              paddingHorizontal: 14,
            }}
          />
          <View style={{ marginTop: 16 }}>
            <NewBotModel
              spaceId={spaceId}
              modelKey={modelKey}
              onChange={(key) => setModel({ spaceId, key })}
              onOpenList={(value) =>
                router.push({ pathname: "/bot-model", params: { spaceId, value } })
              }
              disabled={pending}
            />
          </View>
          <View style={{ marginTop: 24 }}>
            <BotLookPicker
              value={appearance.color}
              identity={identity}
              organicIdentities={ORGANIC_PREVIEW_IDENTITIES}
              avatarSet={avatarSet}
              disabled={pending}
              onChange={(color, picked) => {
                userPickedLook.current = true;
                setLook((current) => ({ ...current, color, identity: picked ?? current.identity }));
              }}
            />
          </View>
        </ScrollView>
        <View
          style={{
            paddingLeft: sideInsets.paddingLeft + 24,
            paddingRight: sideInsets.paddingRight + 24,
            paddingTop: 12,
            paddingBottom: Math.max(16, insets.bottom),
          }}
        >
          {error ? (
            <Text accessibilityRole="alert" style={{ color: tokens.destructive, marginBottom: 12 }}>
              {error}
            </Text>
          ) : null}
          <NativeActionButton
            fill
            label={pending ? t`Creating…` : t`Create`}
            disabled={!trimmed || pending || !spacesReady || botsLocked}
            onPress={create}
            style={{ borderRadius: 28 }}
          />
        </View>
      </KeyboardAvoidingView>
    </>
  );
}
