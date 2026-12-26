import type { MenuAction } from "@expo/ui/community/menu";
import type { ReactNode } from "react";
import { resolveMobileAppearance } from "../../lib/appearance/appearance";
import { FullWidthMenu } from "./full-width-menu";

/** A full-width row that opens a native menu when tapped. */
export function RowMenu({
  actions,
  onAction,
  children,
}: {
  actions: MenuAction[];
  onAction: (action: string) => void;
  children: ReactNode;
}) {
  return (
    <FullWidthMenu
      actions={actions}
      colorScheme={resolveMobileAppearance()}
      onPressAction={({ nativeEvent }) => onAction(nativeEvent.event)}
    >
      {children}
    </FullWidthMenu>
  );
}
