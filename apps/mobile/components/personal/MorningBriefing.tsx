import { SettingsGroup } from "../settings/settings-group";
import { MenuPicker } from "../ui/menu-picker";
import { useDaySetting } from "./ProactiveFrequency";

const label = "아침 브리핑";
const choices = [
  { key: "off", label: "끄기" },
  ...[5, 6, 7, 8, 9, 10, 11].map((hour) => ({ key: String(hour), label: `오전 ${hour}시` })),
];

/** 아침 브리핑을 받을 시각. 개인 비서가 없거나 이 설정을 모르는 옛 서버면 보이지 않는다. */
export function MorningBriefing() {
  const { data, save } = useDaySetting(label);
  if (!data?.morning) return null;
  const { enabled, morning } = data;
  return (
    <SettingsGroup
      footer={
        enabled === false
          ? "지금은 멈춰 있어요. 비서 알림을 다시 켜면 보내 드려요."
          : "오늘 일정, 답할 메일, 메일과 회의에서 나온 일, 답을 기다리는 메일, 할 일을 한 번 알려 드려요. 메일과 회의에서 나온 일은 메일에서 하겠다고 하신 일과 회의록의 할 일이에요. 일정은 이 앱의 달력과 연결한 구글 캘린더에서 가져와요. 폰 달력의 일정은 아직 넣지 못해요."
      }
    >
      <MenuPicker
        label={label}
        choices={choices}
        value={morning}
        disabled={save.pending}
        onChange={(next) => next !== morning && save.run({ action: "morning", value: next })}
      />
    </SettingsGroup>
  );
}
