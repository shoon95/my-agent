import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { Modal, Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSheetPadding } from "../../lib/layout/side-insets";
import { native, useThemedStyles } from "../../lib/native/native";
import { WindowKeyboardAvoidingView } from "../ui/window-keyboard-avoiding-view";
import { SheetBar, SheetBarClose, SheetBarConfirm } from "./sheet-bar";

/** Shared pageSheet modal frame with cancel/confirm bar (or custom leading/trailing slots) and safe-area insets. */
export function FormModalSheet({
  visible = true,
  title,
  subtitle,
  confirmLabel,
  canConfirm = true,
  busy = false,
  onClose,
  onConfirm,
  onShow,
  leading,
  trailing,
  automaticallyAdjustKeyboardInsets,
  sheetStyle,
  contentContainerStyle,
  children,
}: {
  visible?: boolean;
  title?: string;
  subtitle?: string;
  confirmLabel?: string;
  canConfirm?: boolean;
  busy?: boolean;
  onClose: () => void;
  onConfirm?: () => void;
  onShow?: () => void;
  leading?: ReactNode;
  trailing?: ReactNode;
  automaticallyAdjustKeyboardInsets?: boolean;
  sheetStyle?: StyleProp<ViewStyle>;
  contentContainerStyle?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const styles = useThemedStyles(createStyles);
  const sheetPadding = useSheetPadding();
  const handleClose = () => {
    if (!busy) onClose();
  };
  const body = (
    <ScrollView
      contentContainerStyle={[styles.content, contentContainerStyle]}
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets={automaticallyAdjustKeyboardInsets}
    >
      {title ? (
        <View>
          <Text accessibilityRole="header" style={styles.heading} numberOfLines={2}>
            {title}
          </Text>
          {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
        </View>
      ) : null}
      {children}
    </ScrollView>
  );

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={handleClose}
      onShow={onShow}
    >
      <View accessibilityViewIsModal style={[styles.sheet, sheetPadding, sheetStyle]}>
        <SheetBar
          leading={
            leading !== undefined ? (
              leading
            ) : (
              <SheetBarClose label={t`Cancel`} disabled={busy} onPress={handleClose} />
            )
          }
          trailing={
            trailing !== undefined ? (
              trailing
            ) : confirmLabel && onConfirm ? (
              <SheetBarConfirm
                label={confirmLabel}
                disabled={!canConfirm || busy}
                busy={busy}
                onPress={onConfirm}
              />
            ) : null
          }
        />
        {Platform.OS === "android" ? (
          // `automaticallyAdjustKeyboardInsets`는 아이폰에만 있고, 안드로이드의 창은 자판이 떠도 줄지 않는다.
          <WindowKeyboardAvoidingView style={styles.body}>{body}</WindowKeyboardAvoidingView>
        ) : (
          body
        )}
      </View>
    </Modal>
  );
}

function createStyles() {
  return StyleSheet.create({
    sheet: { flex: 1, backgroundColor: native.groupedPage },
    body: { flex: 1 },
    content: { paddingHorizontal: 16, paddingBottom: 32, gap: 16 },
    heading: {
      fontSize: 22,
      fontWeight: "600",
      color: native.label,
      paddingHorizontal: 4,
      paddingTop: 4,
    },
    subtitle: {
      fontSize: 15,
      color: native.secondaryLabel,
      paddingHorizontal: 4,
      marginTop: 2,
    },
  });
}
