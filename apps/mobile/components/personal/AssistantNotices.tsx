import { useState } from "react";
import { SettingsGroup, SettingsInputRow, SettingsRow } from "../settings/settings-group";
import { MorningBriefing } from "./MorningBriefing";
import { ProactiveFrequency, useDaySetting } from "./ProactiveFrequency";

/** 비서가 언제 얼마나 먼저 말할지와, 무엇에 관심이 있는지. 개인 비서가 없으면 보이지 않는다. */
export function AssistantNotices() {
  const [draft, edit] = useState<string | null>(null);
  const { data, save } = useDaySetting("비서 알림");
  const care = useDaySetting("이런 걸 챙겨 주세요", () => edit(null)).save;
  const { enabled, interests } = data ?? {};
  const text = draft ?? interests ?? "";
  return (
    <>
      {enabled === false ? (
        <SettingsGroup footer="지금은 비서가 먼저 알리지 않아요.">
          <SettingsRow
            tinted
            title="비서 알림 다시 켜기"
            disabled={save.pending}
            onPress={() =>
              save.run((now: { interests?: string }) => ({
                action: "preferences",
                enabled: true,
                text: now.interests ?? "",
              }))
            }
          />
        </SettingsGroup>
      ) : null}
      <ProactiveFrequency />
      <MorningBriefing />
      {interests === undefined ? null : (
        <SettingsGroup
          label="이런 걸 챙겨 주세요"
          footer="비서가 목표, 할 일, 회의록, 개인 대화를 Codex로 살펴보고 먼저 말해요. 이동 시간을 어림하려고 일정의 장소 이름을 AI 모델 회사로 보내요."
        >
          <SettingsInputRow
            multiline
            maxLength={500}
            editable={!care.pending}
            accessibilityLabel="이런 걸 챙겨 주세요"
            placeholder="예) 스터디 전에는 연습 문제를 준비해 줘"
            value={text}
            onChangeText={edit}
          />
          {text === interests ? null : (
            <SettingsRow
              tinted
              title="저장"
              disabled={care.pending}
              onPress={() =>
                care.run((now: { enabled?: boolean }) => ({
                  action: "preferences",
                  enabled: now.enabled !== false,
                  text,
                }))
              }
            />
          )}
        </SettingsGroup>
      )}
    </>
  );
}
