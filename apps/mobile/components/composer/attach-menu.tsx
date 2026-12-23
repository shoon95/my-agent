import type { MenuAction } from "@expo/ui/community/menu";
import { MenuView } from "@expo/ui/community/menu";
import { useLingui } from "@lingui/react/macro";
import { View } from "react-native";
import { useMobileTokens, useResolvedAppearance } from "../../lib/native/native";
import { NativeSymbol } from "../native/native-symbol";

/** The button that opens the ways to attach a file, at the start of the message box. */
export function AttachMenu({
  actions,
  onPick,
  hitSlop,
  bottomInset,
}: {
  actions: MenuAction[];
  onPick: (source: string) => void;
  hitSlop: number;
  bottomInset: number;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  return (
    <MenuView
      actions={actions}
      colorScheme={useResolvedAppearance()}
      onPressAction={(event) => onPick(event.nativeEvent.event)}
      // The native menu host sizes to its child and drops the child's margin. The menu takes
      // no hit slop, so its child is the full 44-point target, overlapping the space around it.
      style={{ marginBottom: bottomInset - hitSlop, marginHorizontal: -hitSlop }}
    >
      <View
        accessible
        accessibilityRole="button"
        accessibilityLabel={t`Attach file`}
        style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
      >
        <NativeSymbol ios="plus" android="add" size={20} color={tokens.foreground} />
      </View>
    </MenuView>
  );
}
