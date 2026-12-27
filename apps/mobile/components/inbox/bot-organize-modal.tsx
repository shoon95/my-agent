import { useLingui } from "@lingui/react/macro";
import { SNOOZE_PRESETS, snoozePresetTime } from "@rakazo/core";
import type { ComponentProps } from "react";
import { useState } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import type { MobileBot, MobileBotSection } from "../../lib/api/mobile-types";
import { errorText } from "../../lib/api/user-error";
import { mobileTokens } from "../../lib/appearance/appearance";
import type { InboxRowAction } from "../../lib/inbox/inbox-swipe";
import { SNOOZE_LABELS } from "../../lib/inbox/inbox-swipe";
import { confirmDeleteSection } from "../../lib/inbox/sections/confirm-delete-section";
import { useSideInsets } from "../../lib/layout/side-insets";
import { announceToScreenReader } from "../../lib/native/announce";
import { native, useThemedStyles } from "../../lib/native/native";
import { NativeActionButton } from "../native/native-action-button";
import { NativeSheet, useNativeSheet } from "../native/native-sheet";
import { NativeSymbol } from "../native/native-symbol";
import { WindowKeyboardAvoidingView } from "../ui/window-keyboard-avoiding-view";

export type BotOrganizationUpdate = {
  pinned?: boolean;
  sectionId?: string | null;
  notifyOnFinish?: boolean;
};

export function BotOrganizeModal({
  bot,
  sections,
  onClose,
  onUpdate,
  onCreateSection,
  onRenameSection,
  onDeleteSection,
  snoozed,
  onSnooze,
  onReorder,
  onAction,
  onSettings,
}: {
  bot: Pick<MobileBot, "name" | "pinned" | "sectionId"> &
    Partial<Pick<MobileBot, "notifyOnFinish" | "unread">>;
  sections: MobileBotSection[];
  onClose: () => void;
  onUpdate: (update: BotOrganizationUpdate) => Promise<void>;
  onCreateSection: (name: string) => Promise<void>;
  onRenameSection: (sectionId: string, name: string) => Promise<void>;
  onDeleteSection: (sectionId: string) => Promise<void>;
  /** Snoozed until a time still ahead. */
  snoozed?: boolean;
  /** An ISO wake time, or null to unsnooze. */
  onSnooze?: (until: string | null) => Promise<void>;
  /** Closes the sheet and enters bot reorder mode. */
  onReorder?: () => void;
  /** 읽음 표시, 보관, 삭제. 목록이 바로 바뀌고 실패도 목록이 알린다. */
  onAction: (action: InboxRowAction) => void;
  /** 이름과 다른 설정을 고치는 화면을 연다. */
  onSettings: () => void;
}) {
  const Sheet = useNativeSheet();
  const styles = useThemedStyles(createBotOrganizeStyles);
  const sideInsets = useSideInsets();
  const { t, i18n } = useLingui();
  const currentSection = sections.find((section) => section.id === bot.sectionId) ?? null;
  // 다시 알림과 섹션은 한 줄로 접어 두고, 누른 것 하나만 펼친다.
  const [open, setOpen] = useState<"snooze" | "section" | null>(null);
  const [mode, setMode] = useState<"idle" | "create" | "rename">("idle");
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(request: () => Promise<void>, fallback = t`Could not update chat`) {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await request();
      onClose();
    } catch (err) {
      const message = errorText(err, fallback);
      setError(message);
      announceToScreenReader(message);
      setSaving(false);
    }
  }

  function startCreate() {
    setMode("create");
    setName("");
    setError(null);
  }

  function startRename() {
    if (!currentSection) return;
    setMode("rename");
    setName(currentSection.name);
    setError(null);
  }

  function confirmDelete() {
    if (!currentSection) return;
    confirmDeleteSection(
      currentSection,
      () => void save(() => onDeleteSection(currentSection.id), t`Could not delete section`),
    );
  }

  function leave(next: () => void) {
    onClose();
    next();
  }

  if (Sheet === undefined) return null;

  const content = (
    <View
      style={
        Sheet
          ? styles.nativeSheet
          : Platform.OS === "ios"
            ? [styles.nativeSheet, styles.formSheetContent]
            : styles.sheet
      }
    >
      <Text style={styles.title} numberOfLines={1}>
        {bot.name}
      </Text>
      <MenuRow
        ios={bot.unread ? "checkmark.message" : "message.badge"}
        android={bot.unread ? "mail-open-outline" : "mail-unread-outline"}
        label={bot.unread ? t`Mark as Read` : t`Mark as Unread`}
        disabled={saving}
        onPress={() => leave(() => onAction(bot.unread ? "read" : "unread"))}
      />
      <Pressable
        accessibilityRole="button"
        disabled={saving}
        onPress={() => void save(() => onUpdate({ pinned: !bot.pinned }))}
        style={({ pressed }) => [styles.action, pressed && styles.pressed]}
      >
        <NativeSymbol
          ios={bot.pinned ? "pin.slash" : "pin"}
          android={bot.pinned ? "pin-outline" : "pin"}
          size={18}
        />
        <Text style={styles.actionLabel}>{bot.pinned ? t`Unpin` : t`Pin`}</Text>
      </Pressable>
      {onReorder ? (
        <Pressable
          accessibilityRole="button"
          disabled={saving}
          onPress={() => {
            onClose();
            onReorder();
          }}
          style={({ pressed }) => [styles.action, pressed && styles.pressed]}
        >
          <NativeSymbol ios="arrow.up.arrow.down" android="swap-vertical-outline" size={18} />
          <Text style={styles.actionLabel}>{t`Reorder`}</Text>
        </Pressable>
      ) : null}
      <MenuRow
        ios="gearshape"
        android="settings-outline"
        label={t`Settings`}
        disabled={saving}
        onPress={() => leave(onSettings)}
      />
      {typeof bot.notifyOnFinish === "boolean" ? (
        <Pressable
          accessibilityRole="button"
          disabled={saving}
          onPress={() => void save(() => onUpdate({ notifyOnFinish: !bot.notifyOnFinish }))}
          style={({ pressed }) => [styles.action, pressed && styles.pressed]}
        >
          <NativeSymbol
            ios={bot.notifyOnFinish ? "bell.slash" : "bell"}
            android={bot.notifyOnFinish ? "notifications-off-outline" : "notifications-outline"}
            size={18}
          />
          <Text style={styles.actionLabel}>
            {bot.notifyOnFinish ? t`Silence notifications` : t`Resume notifications`}
          </Text>
        </Pressable>
      ) : null}
      {onSnooze && snoozed ? (
        <Pressable
          accessibilityRole="button"
          disabled={saving}
          onPress={() => void save(() => onSnooze(null))}
          style={({ pressed }) => [styles.action, pressed && styles.pressed]}
        >
          <NativeSymbol ios="moon.zzz" android="moon-outline" size={18} />
          <Text style={styles.actionLabel}>{t`Unsnooze`}</Text>
        </Pressable>
      ) : null}
      {onSnooze && !snoozed ? (
        <>
          <MenuRow
            ios="moon.zzz"
            android="moon-outline"
            label={t`Snooze`}
            expanded={open === "snooze"}
            disabled={saving}
            onPress={() => setOpen(open === "snooze" ? null : "snooze")}
          />
          {(open === "snooze" ? SNOOZE_PRESETS : []).map((preset) => (
            <Pressable
              key={preset}
              accessibilityRole="button"
              disabled={saving}
              onPress={() =>
                void save(() => onSnooze(snoozePresetTime(preset, new Date()).toISOString()))
              }
              style={({ pressed }) => [
                styles.action,
                styles.nestedAction,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.actionLabel}>{i18n._(SNOOZE_LABELS[preset])}</Text>
            </Pressable>
          ))}
        </>
      ) : null}
      <MenuRow
        ios="folder"
        android="folder-outline"
        label={t`Move to`}
        value={currentSection?.name}
        expanded={open === "section"}
        disabled={saving}
        onPress={() => {
          setMode("idle");
          setOpen(open === "section" ? null : "section");
        }}
      />
      {open === "section" ? (
        <View style={styles.nested}>
          <ScrollView
            style={styles.sectionOptions}
            keyboardShouldPersistTaps="handled"
            nestedScrollEnabled={Sheet ? true : undefined}
          >
            {sections.map((section) => (
              <SectionOption
                key={section.id}
                label={section.name}
                selected={bot.sectionId === section.id}
                disabled={saving || bot.sectionId === section.id}
                onPress={() => void save(() => onUpdate({ sectionId: section.id }))}
              />
            ))}
            <SectionOption
              label={t`Unassigned`}
              selected={bot.sectionId === null}
              disabled={saving || bot.sectionId === null}
              onPress={() => void save(() => onUpdate({ sectionId: null }))}
            />
          </ScrollView>
          {mode === "create" || mode === "rename" ? (
            <View style={styles.newSectionRow}>
              <TextInput
                autoFocus
                value={name}
                onChangeText={setName}
                maxLength={60}
                placeholder={t`Section name`}
                placeholderTextColor={native.secondaryLabel}
                style={[styles.newSectionInput, Sheet ? styles.nativeSheetInput : null]}
              />
              <NativeActionButton
                label={mode === "rename" ? t`Save` : t`Create`}
                accessibilityLabel={mode === "rename" ? t`Save section name` : t`Create section`}
                fill={false}
                style={{ alignSelf: "center" }}
                disabled={
                  saving ||
                  !name.trim() ||
                  (mode === "rename" && name.trim() === currentSection?.name)
                }
                onPress={() => {
                  const trimmed = name.trim();
                  if (mode === "rename" && currentSection) {
                    void save(() => onRenameSection(currentSection.id, trimmed));
                    return;
                  }
                  void save(() => onCreateSection(trimmed));
                }}
              />
            </View>
          ) : (
            <>
              <Pressable
                disabled={saving}
                onPress={startCreate}
                style={({ pressed }) => [styles.action, pressed && styles.pressed]}
              >
                <NativeSymbol ios="folder.badge.plus" android="folder-outline" size={18} />
                <Text style={styles.actionLabel}>{t`New section`}</Text>
              </Pressable>
              {currentSection ? (
                <Pressable
                  disabled={saving}
                  onPress={startRename}
                  style={({ pressed }) => [styles.action, pressed && styles.pressed]}
                >
                  <NativeSymbol ios="pencil" android="pencil-outline" size={18} />
                  <Text style={styles.actionLabel}>{t`Rename section`}</Text>
                </Pressable>
              ) : null}
              {currentSection ? (
                <Pressable
                  accessibilityRole="button"
                  disabled={saving}
                  onPress={confirmDelete}
                  style={({ pressed }) => [styles.action, pressed && styles.pressed]}
                >
                  <NativeSymbol
                    ios="trash"
                    android="trash-outline"
                    size={18}
                    color={mobileTokens().destructive}
                  />
                  <Text style={[styles.actionLabel, styles.destructive]}>{t`Delete section`}</Text>
                </Pressable>
              ) : null}
            </>
          )}
        </View>
      ) : null}
      <MenuRow
        ios="archivebox"
        android="archive-outline"
        label={t`Archive`}
        disabled={saving}
        onPress={() => leave(() => onAction("archive"))}
      />
      <MenuRow
        ios="trash"
        android="trash-outline"
        label={t`Delete`}
        destructive
        disabled={saving}
        onPress={() => leave(() => onAction("delete"))}
      />
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <NativeActionButton
        label={t`Cancel`}
        prominence="secondary"
        fill
        style={styles.cancel}
        onPress={onClose}
      />
    </View>
  );
  if (Sheet) {
    return (
      <NativeSheet Sheet={Sheet} onClose={onClose} label={bot.name}>
        {content}
      </NativeSheet>
    );
  }
  if (Platform.OS === "ios") {
    return (
      <Modal
        animationType="slide"
        presentationStyle="formSheet"
        allowSwipeDismissal
        onRequestClose={onClose}
      >
        <WindowKeyboardAvoidingView style={{ ...styles.formSheet, ...sideInsets }}>
          {content}
        </WindowKeyboardAvoidingView>
      </Modal>
    );
  }
  return (
    <Modal transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.overlay}>
        <Pressable
          accessibilityLabel={t`Close chat organization`}
          style={StyleSheet.absoluteFill}
          onPress={onClose}
        />
        {content}
      </KeyboardAvoidingView>
    </Modal>
  );
}

function MenuRow({
  ios,
  android,
  label,
  value,
  expanded,
  destructive,
  disabled,
  onPress,
}: Pick<ComponentProps<typeof NativeSymbol>, "ios" | "android"> & {
  label: string;
  /** 줄 끝에 흐리게 보일 지금 값. */
  value?: string;
  /** 펼치는 줄이면 지금 펼쳐졌는지. */
  expanded?: boolean;
  destructive?: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const styles = useThemedStyles(createBotOrganizeStyles);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled, expanded }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.action, pressed && styles.pressed]}
    >
      <NativeSymbol
        ios={ios}
        android={android}
        size={18}
        color={destructive ? mobileTokens().destructive : undefined}
      />
      <Text style={[styles.actionLabel, destructive && styles.destructive]}>{label}</Text>
      {value ? (
        <Text numberOfLines={1} style={styles.value}>
          {value}
        </Text>
      ) : null}
      {expanded === undefined ? null : (
        <NativeSymbol
          ios={expanded ? "chevron.up" : "chevron.down"}
          android={expanded ? "chevron-up" : "chevron-down"}
          size={16}
          color={mobileTokens().mutedForeground}
        />
      )}
    </Pressable>
  );
}

function SectionOption({
  label,
  selected,
  disabled,
  onPress,
}: {
  label: string;
  selected: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const styles = useThemedStyles(createBotOrganizeStyles);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.sectionOption, pressed && styles.pressed]}
    >
      <NativeSymbol ios="folder" android="folder-outline" size={18} />
      <Text style={styles.actionLabel} numberOfLines={1}>
        {label}
      </Text>
      {selected ? <NativeSymbol ios="checkmark" android="checkmark" size={17} /> : null}
    </Pressable>
  );
}

function createBotOrganizeStyles() {
  const tokens = mobileTokens();
  return StyleSheet.create({
    overlay: {
      flex: 1,
      justifyContent: "flex-end",
      backgroundColor: tokens.overlay,
    },
    sheet: {
      maxHeight: "82%",
      flexShrink: 1,
      borderTopLeftRadius: 22,
      borderTopRightRadius: 22,
      backgroundColor: native.fillPressed,
      paddingHorizontal: 16,
      paddingTop: 18,
      paddingBottom: 28,
    },
    formSheet: { flex: 1, backgroundColor: tokens.background, paddingTop: 18 },
    // The keyboard shrinks the section list so the name field stays visible.
    formSheetContent: { flexShrink: 1 },
    nativeSheet: {
      paddingHorizontal: 16,
      paddingBottom: 28,
    },
    title: {
      color: native.label,
      fontSize: 18,
      fontWeight: "600",
      paddingHorizontal: 8,
      paddingBottom: 10,
    },
    action: {
      minHeight: 46,
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      borderRadius: 11,
      paddingHorizontal: 10,
    },
    pressed: {
      backgroundColor: native.fill,
    },
    actionLabel: {
      flex: 1,
      color: native.label,
      fontSize: 16,
    },
    // 펼친 항목은 윗줄의 글과 나란히 시작한다.
    nested: { paddingStart: 30 },
    nestedAction: { paddingStart: 40 },
    value: { color: native.secondaryLabel, fontSize: 15, maxWidth: "45%" },
    sectionOptions: {
      maxHeight: 230,
      flexShrink: 1,
    },
    sectionOption: {
      minHeight: 44,
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      borderRadius: 11,
      paddingHorizontal: 10,
    },
    newSectionRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 8,
      paddingVertical: 6,
    },
    // The sheet surface is the card fill, so the field sits on the screen background.
    nativeSheetInput: {
      backgroundColor: tokens.background,
      borderWidth: 1,
      borderColor: tokens.border,
    },
    newSectionInput: {
      flex: 1,
      height: 40,
      borderRadius: 10,
      backgroundColor: native.fill,
      color: native.label,
      paddingHorizontal: 12,
      fontSize: 16,
    },
    destructive: { color: tokens.destructive },
    error: {
      color: tokens.destructive,
      fontSize: 13,
      paddingHorizontal: 10,
      paddingTop: 8,
    },
    cancel: { marginTop: 14 },
  });
}
