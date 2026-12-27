import { Alert } from "react-native";
import { currentSessionGeneration } from "../../lib/api/session";
import { requestPersonal } from "../../lib/meetings/personal-api";
import { accountQuery, queryClient, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { ACCOUNT_SETTINGS } from "../../lib/query/settings-target";
import { personalServer } from "../../lib/settings/personal-server";
import { SettingsGroup } from "../settings/settings-group";
import { MenuPicker } from "../ui/menu-picker";

type Day = {
  enabled?: boolean;
  interests?: string;
  frequency?: { value: string; perDay: number };
  morning?: string;
};
const label = "먼저 말 걸기";
const choices = [
  { key: "less", label: "적게" },
  { key: "normal", label: "보통" },
  { key: "more", label: "자주" },
];

type Change = object | ((now: Day) => object);

/**
 * 개인 비서의 오늘 자료와, 그 안의 설정 하나를 바꾸는 요청. 개인 비서가 없으면 묻지 않는다.
 * 다른 값도 함께 보내야 하는 요청은 함수로 주면, 다른 기기에서 바꾼 것을 덮지 않게 새로 읽어 만든다.
 */
export function useDaySetting(label: string, onSaved?: () => void) {
  const generation = currentSessionGeneration();
  const read = accountQuery("personal-today", () => requestPersonal<Day>(generation, "today"));
  const { data } = useScreenQuery(read, { enabled: personalServer() });
  const save = useSave({
    target: ACCOUNT_SETTINGS,
    save: async (change: Change) =>
      requestPersonal<Day>(
        generation,
        "today",
        typeof change === "function"
          ? change(await requestPersonal<Day>(generation, "today"))
          : change,
      ),
    onSaved: (day) => {
      queryClient.setQueryData(read.queryKey, day);
      onSaved?.();
    },
    onFailed: () => Alert.alert(label, "바꾸지 못했어요. 잠시 뒤 다시 시도해 주세요."),
  });
  return { data, save };
}

/** 비서가 먼저 말 거는 횟수. 개인 비서가 없거나 이 설정을 모르는 옛 서버면 보이지 않는다. */
export function ProactiveFrequency() {
  const { data, save } = useDaySetting(label);
  if (!data?.frequency) return null;
  const { value, perDay } = data.frequency;
  return (
    <SettingsGroup
      footer={
        data.enabled === false
          ? `지금은 멈춰 있어요. 비서 알림을 다시 켜면 하루에 ${perDay}번까지 먼저 말해요.`
          : `하루에 ${perDay}번까지 먼저 말해요. 직접 정한 알림과 중요한 메일은 세지 않아요. 아침 브리핑과 일정에 관한 알림은 횟수를 다 써도 와요.`
      }
    >
      <MenuPicker
        label={label}
        choices={choices}
        value={value}
        disabled={save.pending}
        onChange={(next) => next !== value && save.run({ action: "frequency", value: next })}
      />
    </SettingsGroup>
  );
}
