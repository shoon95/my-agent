import { useLingui } from "@lingui/react/macro";
import { typeScale } from "@rakazo/ui-tokens";
import type { ReactNode } from "react";
import { Modal, Platform, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { mobileTokens } from "../../lib/appearance/appearance";
import { useSheetPadding } from "../../lib/layout/side-insets";
import { useThemedStyles } from "../../lib/native/native";
import { SheetBar, SheetBarClose } from "../native/sheet-bar";

/** Text too long for where it stands, on a sheet that opens at its start. */
export function ReadingSheet({
  visible,
  onClose,
  children,
}: {
  visible: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const styles = useThemedStyles(createStyles);
  const sheetPadding = useSheetPadding();
  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <View accessibilityViewIsModal style={[styles.sheet, sheetPadding]}>
        <SheetBar leading={<SheetBarClose label={t`Done`} onPress={onClose} />} />
        <ScrollView contentContainerStyle={styles.content}>{children}</ScrollView>
      </View>
    </Modal>
  );
}

/** A message as one block of plain text, so a selection can span paragraphs. */
export function SelectTextSheet({ text, onClose }: { text: string | null; onClose: () => void }) {
  const styles = useThemedStyles(createStyles);
  return (
    <ReadingSheet visible={text !== null} onClose={onClose}>
      {Platform.OS === "ios" ? (
        // iOS selectable Text only copies the whole message; a read-only text
        // view gets the native handles and edit menu. The sheet scrolls, not
        // the text view, which would open scrolled toward its caret.
        <TextInput
          value={text ?? ""}
          editable={false}
          multiline
          scrollEnabled={false}
          style={[styles.text, styles.iosTextInput]}
        />
      ) : (
        <Text selectable style={styles.text}>
          {text}
        </Text>
      )}
    </ReadingSheet>
  );
}

function createStyles() {
  const tokens = mobileTokens();
  return StyleSheet.create({
    sheet: { flex: 1, backgroundColor: tokens.background },
    content: { paddingHorizontal: 20, paddingBottom: 40 },
    text: { color: tokens.foreground, ...typeScale.body },
    iosTextInput: { paddingTop: 0, paddingBottom: 0 },
  });
}
