// My Agent v19에서 수정한 Rakazo 파일입니다. 변경 내역은 저장소의 MIGRATION.md에 있습니다.
import { useLingui } from "@lingui/react/macro";
import { canCreateAvatarDesigner } from "@rakazo/contracts";
import { APP_LOCALE_LABELS, avatarDesignerRequest } from "@rakazo/core";
import { appIconLabel } from "@rakazo/i18n/app-icon";
import { avatarRequestText } from "@rakazo/i18n/avatar-label";
import { serverAdminCopy } from "@rakazo/i18n/server-admin";
import * as Clipboard from "expo-clipboard";
import { useFocusEffect, useIsFocused, useNavigation, useRouter } from "expo-router";
import { useCallback, useSyncExternalStore } from "react";
import { Alert, Platform, Text, View } from "react-native";
import { AvatarPackPicker } from "../../components/bots/avatar-pack-picker";
import { supportsComposerHardwareEnter } from "../../components/composer/composer-keyboard";
import { NativeSegmentedControl } from "../../components/native/native-segmented-control";
import { AppLockSettings } from "../../components/settings/app-lock-settings";
import {
  SettingsGroup,
  SettingsLabel,
  SettingsRow,
  SettingsSwitch,
} from "../../components/settings/settings-group";
import { SettingsScreen } from "../../components/settings/settings-screen";
import { currentApiBase, selectedSpaceId, subscribeSpaceSelection } from "../../lib/api/api";
import type { MobileMe } from "../../lib/api/mobile-types";
import { useLiveStream } from "../../lib/api/roster-signals";
import { errorText } from "../../lib/api/user-error";
import { appIconRead } from "../../lib/appearance/app-icon";
import {
  getCachedAppearancePreference,
  setAppearancePreference,
} from "../../lib/appearance/appearance";
import { useMainBot } from "../../lib/bots/main-bot";
import { readComposerDraft, writeComposerDraft } from "../../lib/composer/composer-draft";
import {
  setComposerEnterToSendPreference,
  useComposerHardwareEnterPreference,
} from "../../lib/composer/composer-enter-to-send-preference";
import {
  getCachedComposerModelPicker,
  setComposerModelPicker,
  subscribeComposerModelPicker,
} from "../../lib/composer/composer-model-picker-preference";
import { useUiLocale } from "../../lib/i18n/i18n";
import {
  getHapticsEnabled,
  loadHapticsPreference,
  setHapticsEnabled,
  subscribeHaptics,
} from "../../lib/native/haptics";
import { useThemedStyles } from "../../lib/native/native";
import {
  getCachedRemoteImagesEnabled,
  setRemoteImagesPreference,
  subscribeRemoteImages,
} from "../../lib/preferences/remote-images-preference";
import {
  getCachedResponseStreamingEnabled,
  setResponseStreamingPreference,
  subscribeResponseStreaming,
} from "../../lib/preferences/response-streaming";
import { accountRpcQuery, queryClient, rpcQuery, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { ACCOUNT_SETTINGS } from "../../lib/query/settings-target";
import { useChatSettings } from "../../lib/settings/chat-settings";
import { personalServer } from "../../lib/settings/personal-server";
import { createSettingsPageStyles } from "../../lib/settings/settings-page-styles";
import { openFromSettingsSheet } from "../../lib/settings/settings-sheet";
import { useOrganizations } from "../../lib/spaces/organizations";

let hapticsSaveVersion = 0;

function MainBotRow() {
  const { t } = useLingui();
  const router = useRouter();
  const { me, main, spaces } = useMainBot();
  const missing = me?.mainBotId ? t`Can't be shown here` : t`None`;
  const value = spaces.data && (main?.name ?? missing);
  return (
    <SettingsRow
      accessibilityRole="button"
      accessibilityLabel={t`My assistant`}
      accessibilityValue={{ text: value }}
      chevron="right"
      onPress={() => router.push("/main-bot")}
      title={t`My assistant`}
      value={value}
    />
  );
}

export default function General() {
  const { t } = useLingui();
  const navigation = useNavigation();
  const locale = useUiLocale();
  const router = useRouter();
  const styles = useThemedStyles(createSettingsPageStyles);
  // Read on every visit, so a failed read retries when the page is shown again.
  const organizations = useOrganizations().data?.organizations;
  const meRead = accountRpcQuery("me");
  const { me, chatSave, chatSaveDisabled } = useChatSettings();
  const admin = me?.serverAdminSetup && serverAdminCopy(me.serverAdminSetup, me.email);
  useLiveStream(useIsFocused());
  const spaceId = useSyncExternalStore(subscribeSpaceSelection, selectedSpaceId);
  const generation = useScreenQuery(
    rpcQuery("botAvatars/generation", undefined, spaceId ?? undefined),
  );
  const designer = useSave({
    target: spaceId ? { scope: "space", spaceId } : undefined,
    save: (userId: string, send) => {
      const apiBase = currentApiBase();
      return avatarDesignerRequest(
        [apiBase, userId, spaceId],
        avatarRequestText(),
        (input) => send("botAvatars/createDesigner", input),
        (threadKey) => readComposerDraft({ apiBase, userId, threadKey }).text,
        (threadKey, text) => writeComposerDraft({ apiBase, userId, threadKey }, text, []),
      );
    },
    onSaved: ({ bot, draftSaved }) => {
      if (!navigation.isFocused()) return;
      if (!draftSaved) Alert.alert(t`This draft will be lost if you restart the app.`);
      openFromSettingsSheet(router, {
        pathname: "/thread",
        params: { botId: bot.id, threadId: bot.threadId },
      });
    },
    onFailed: (error) => {
      if (navigation.isFocused())
        Alert.alert(errorText(error, t`Couldn't start generating avatars`));
    },
  });
  const botStyle = useSave({
    target: ACCOUNT_SETTINGS,
    save: async (botAvatarSet: NonNullable<MobileMe["botAvatarSet"]>, send) => {
      // The answer is the account as saved, so the picker keeps it if the read after it fails.
      queryClient.setQueryData(meRead.queryKey, await send("preferences/update", { botAvatarSet }));
    },
    stale: [meRead.queryKey],
    onFailed: () => Alert.alert(t`Couldn't update bot style`),
  });
  const { data: appIcon } = useScreenQuery(appIconRead);
  const appearance = getCachedAppearancePreference();
  // 설명은 개인용 문구라 다른 서버에서는 보이지 않는다.
  const explain = (detail: string) => (personalServer() ? detail : undefined);
  const enterToSend = useComposerHardwareEnterPreference();
  const deviceStreamReplies = useSyncExternalStore(
    subscribeResponseStreaming,
    getCachedResponseStreamingEnabled,
    () => false,
  );
  const loadRemoteImages = useSyncExternalStore(
    subscribeRemoteImages,
    getCachedRemoteImagesEnabled,
    () => false,
  );
  const deviceModelPicker = useSyncExternalStore(
    subscribeComposerModelPicker,
    getCachedComposerModelPicker,
    () => false,
  );
  const hapticsEnabled = useSyncExternalStore(
    subscribeHaptics,
    getHapticsEnabled,
    getHapticsEnabled,
  );
  function updateHaptics(value: boolean) {
    const version = ++hapticsSaveVersion;
    const isCurrent = () => version === hapticsSaveVersion && getHapticsEnabled() === value;
    void setHapticsEnabled(value).catch(() => {
      if (!isCurrent()) return;
      Alert.alert(t`Haptics`, t`Could not save`, [
        { text: t`Cancel`, style: "cancel" },
        {
          text: t`Retry`,
          onPress: () => {
            if (isCurrent()) updateHaptics(value);
          },
        },
      ]);
    });
  }

  useFocusEffect(
    useCallback(() => {
      void loadHapticsPreference();
    }, []),
  );

  function updateBotStyle(botAvatarSet: MobileMe["botAvatarSet"] | "") {
    if (me && botAvatarSet) botStyle.run(botAvatarSet);
  }

  return (
    <SettingsScreen>
      <View accessibilityLabel={t`Appearance`} style={styles.section}>
        <SettingsLabel>{t`Appearance`}</SettingsLabel>
        <NativeSegmentedControl
          accessibilityLabel={t`Appearance`}
          onChange={(value) => void setAppearancePreference(value)}
          options={[
            { value: "system", label: t`System` },
            { value: "light", label: t`Light` },
            { value: "dark", label: t`Dark` },
          ]}
          value={appearance}
        />
      </View>

      {me ? (
        <View style={styles.section}>
          <AvatarPackPicker
            label={t`Bot style`}
            disabled={botStyle.pending || designer.pending}
            onCustom={
              canCreateAvatarDesigner(generation.data) ? () => designer.run(me.userId) : undefined
            }
            onChange={updateBotStyle}
            value={botStyle.pending ? botStyle.input : me.botAvatarSet}
          />
        </View>
      ) : null}

      {admin && !personalServer() ? (
        <SettingsGroup>
          <SettingsRow
            title={admin.title}
            detail={admin.detail}
            onPress={
              admin.command
                ? () => {
                    const command = admin.command;
                    if (!command) return;
                    Alert.alert(admin.action, [admin.instructions, command].join("\n\n"), [
                      { text: t`Cancel`, style: "cancel" },
                      {
                        text: t`Copy command`,
                        onPress: () =>
                          void Clipboard.setStringAsync(command).catch(() =>
                            Alert.alert(t`Couldn't copy command`),
                          ),
                      },
                    ]);
                  }
                : undefined
            }
            chevron={admin.command ? "right" : undefined}
          />
        </SettingsGroup>
      ) : null}
      {process.env.EXPO_PUBLIC_MOA === "1" && personalServer() ? (
        <SettingsGroup>
          <SettingsRow
            accessibilityRole="button"
            title={t`이메일 및 비밀번호`}
            chevron="right"
            onPress={() => router.push("/change-password")}
          />
        </SettingsGroup>
      ) : null}
      <SettingsGroup>
        <SettingsRow
          accessibilityRole="button"
          accessibilityLabel={t`Language`}
          accessibilityValue={{ text: APP_LOCALE_LABELS[locale] }}
          chevron="right"
          onPress={() => router.push("/language")}
          title={t`Language`}
          value={APP_LOCALE_LABELS[locale]}
        />
        {me?.mainBotId === undefined ? null : <MainBotRow />}
        {appIcon?.supported ? (
          <SettingsRow
            accessibilityRole="button"
            accessibilityLabel={t`App icon`}
            accessibilityValue={{ text: appIconLabel(appIcon.icon) }}
            chevron="right"
            onPress={() => router.push("/app-icon")}
            title={t`App icon`}
            value={appIconLabel(appIcon.icon)}
          />
        ) : null}
        <SettingsSwitch
          label={t`Haptics`}
          detail={explain(t`버튼을 누르거나 일이 끝나면 폰이 살짝 떨려요.`)}
          value={hapticsEnabled}
          onChange={updateHaptics}
        />
      </SettingsGroup>

      <AppLockSettings />

      {organizations &&
      organizations.length > 1 &&
      me?.chatPreferences?.unifiedInbox !== undefined ? (
        <SettingsGroup label={t`Inbox`}>
          <SettingsSwitch
            label={t`Unified inbox`}
            value={me.chatPreferences.unifiedInbox}
            disabled={chatSaveDisabled}
            onChange={(unifiedInbox) => chatSave.run({ unifiedInbox })}
          />
        </SettingsGroup>
      ) : null}
      <SettingsGroup>
        <SettingsSwitch
          label={t`Stream replies`}
          detail={explain(t`끄면 답을 다 쓴 다음 한 번에 보여요.`)}
          value={me?.chatPreferences?.streamReplies ?? deviceStreamReplies}
          disabled={chatSaveDisabled}
          onChange={(checked) => {
            if (me?.chatPreferences) chatSave.run({ streamReplies: checked });
            else void setResponseStreamingPreference(checked ? "on" : "off");
          }}
        />
        <SettingsSwitch
          label={t`Model picker in chat`}
          detail={explain(t`글 쓰는 칸 옆에서 답할 AI를 바꿀 수 있어요. 평소에는 꺼 두어도 돼요.`)}
          value={me?.chatPreferences?.composerModelPicker ?? deviceModelPicker}
          disabled={chatSaveDisabled}
          onChange={(checked) => {
            if (me?.chatPreferences) chatSave.run({ composerModelPicker: checked });
            else void setComposerModelPicker(checked);
          }}
        />
        {supportsComposerHardwareEnter ? (
          <SettingsSwitch
            label={t`Send with Enter`}
            detail={t`Hardware keyboard`}
            value={enterToSend}
            onChange={(checked) => void setComposerEnterToSendPreference(checked)}
          />
        ) : null}
        <SettingsSwitch
          label={t`Load web images automatically`}
          detail={explain(
            t`끄면 사진을 눌러야 보여요. 사진이 있는 사이트에는 내가 봤다는 기록이 남을 수 있어요.`,
          )}
          value={loadRemoteImages}
          onChange={(checked) => void setRemoteImagesPreference(checked ? "on" : "off")}
        />
        {me?.chatPreferences?.openLinksWithoutPrompt === undefined ? null : (
          <SettingsSwitch
            label={t`Open links without asking`}
            detail={t`A link from a bot can lead somewhere other than it shows.`}
            value={me.chatPreferences.openLinksWithoutPrompt}
            disabled={chatSaveDisabled}
            onChange={(openLinksWithoutPrompt) => chatSave.run({ openLinksWithoutPrompt })}
          />
        )}
        <SettingsRow
          accessibilityRole="button"
          chevron="right"
          onPress={() => router.push("/agent-import")}
          title={t`Import an agent`}
        />
        <SettingsRow
          accessibilityRole="button"
          chevron="right"
          onPress={() => router.push("/ai-data-sharing")}
          title={t`AI data sharing`}
        />
      </SettingsGroup>
    </SettingsScreen>
  );
}
