import { useState } from "react";
import {
  SettingsGroup,
  SettingsInputRow,
  SettingsRow,
  SettingsSwitch,
} from "../settings/settings-group";
import type { Day, Save } from "./today-data";
import { when } from "./today-data";

type Props = {
  data: Pick<Day, "enabled" | "interests" | "nextCheck">;
  busy: boolean;
  save: Save;
};

/** 비서가 먼저 살펴보고 알리는 일과, 무엇에 관심이 있는지. */
export function ProactiveSettings({ data, busy, save }: Props) {
  const [draft, edit] = useState<string | null>(null);
  const { enabled, interests, nextCheck } = data;
  const text = draft ?? interests;
  return (
    <>
      <SettingsGroup label="관심사와 제안 방식">
        <SettingsInputRow
          multiline
          maxLength={500}
          editable={!busy}
          accessibilityLabel="관심사와 제안 방식"
          placeholder="예) 스터디 전에는 연습 문제를 준비해 줘"
          value={text}
          onChangeText={edit}
        />
        {text === interests ? null : (
          <SettingsRow
            tinted
            title="관심사 저장"
            disabled={busy}
            onPress={() => void save({ action: "preferences", enabled, text }, () => edit(null))}
          />
        )}
      </SettingsGroup>
      <SettingsGroup footer="매일 네 번과 변경 시 관심사, 목표, 할 일, 최근 회의록, 개인 대화를 서버에서 Codex로 검토해요. 필요한 주제는 한 번 더 확인해요. 이동 시간을 어림하려고 이어진 두 일정의 장소 이름을 AI 모델 회사로 보내요. 끄면 자동 예약도 취소돼요.">
        <SettingsSwitch
          label="자동 제안"
          detail={enabled ? `다음 확인은 ${when(nextCheck)}(한국 시간)이에요.` : undefined}
          value={enabled}
          disabled={busy}
          onChange={(next) => void save({ action: "preferences", enabled: next, text: interests })}
        />
      </SettingsGroup>
    </>
  );
}
