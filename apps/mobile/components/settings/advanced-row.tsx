import { useLingui } from "@lingui/react/macro";
import { SettingsGroup, SettingsRow } from "./settings-group";

/** 아는 사람만 쓰는 설정을 접어 두는 줄. 무엇이 들었는지는 `detail`로 알린다. */
export function AdvancedRow({
  detail,
  open,
  onToggle,
}: {
  detail?: string;
  open: boolean;
  onToggle: () => void;
}) {
  const { t } = useLingui();
  return (
    <SettingsGroup accessibilityLabel={t`Advanced`}>
      <SettingsRow
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        title={t`Advanced`}
        detail={detail}
        chevron={open ? "down" : "right"}
        onPress={onToggle}
      />
    </SettingsGroup>
  );
}
