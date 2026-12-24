import { useState } from "react";
import { View } from "react-native";
import { FormModalSheet } from "../native/form-modal-sheet";
import { NativeActionButton } from "../native/native-action-button";
import { SettingsGroup, SettingsRow } from "../settings/settings-group";

type Promised = { id: string; text: string; detail: string };
/** 글은 서버가 만든다. removed는 목록에서 뺀 것 가운데 되살릴 수 있는 것이다. */
export type Promises = { summary: string; left: Promised[]; removed: Promised[] };
type Props = { promises: Promises; busy: boolean; save: (action: object) => void };

/** 메일과 회의에서 하겠다고 한 일. 남은 것이 있을 때만 한 줄을 보인다. 목록은 마지막 것을 잘못 눌러도 되살릴 수 있게 열어 둔다. */
export function PromiseList({ promises, busy, save }: Props) {
  const [open, setOpen] = useState(false);
  const { summary, left, removed } = promises;
  const button = ({ id, text }: Promised, label: string, to: string) => (
    <NativeActionButton
      label={label}
      accessibilityLabel={`${text} ${label}`}
      prominence="plain"
      fill={false}
      disabled={busy}
      onPress={() => save({ action: "promise", id, to })}
    />
  );
  return (
    <>
      {left.length ? (
        <SettingsGroup>
          <SettingsRow
            title="하겠다고 한 일"
            detail={summary}
            chevron="right"
            onPress={() => setOpen(true)}
          />
        </SettingsGroup>
      ) : null}
      {open ? (
        <FormModalSheet
          title="하겠다고 한 일"
          subtitle={summary}
          busy={busy}
          onClose={() => setOpen(false)}
        >
          {left.length ? (
            <SettingsGroup footer="보낸 메일과 회의록에서 찾은 문장이라 틀릴 수 있어요. 할 일이 아니면 ‘끝냈어요’를 눌러 주세요. 여기서 사라지고 아침 브리핑에도 나오지 않아요.">
              {left.map((item) => (
                <SettingsRow
                  key={item.id}
                  title={item.text}
                  detail={item.detail}
                  trailing={
                    <View style={{ gap: 8 }}>
                      {button(item, "끝냈어요", "remove")}
                      {button(item, "할 일에 넣기", "task")}
                    </View>
                  }
                />
              ))}
            </SettingsGroup>
          ) : null}
          {removed.length ? (
            <SettingsGroup label="목록에서 뺀 일">
              {removed.map((item) => (
                <SettingsRow
                  key={item.id}
                  title={item.text}
                  detail={item.detail}
                  trailing={button(item, "되살리기", "restore")}
                />
              ))}
            </SettingsGroup>
          ) : null}
        </FormModalSheet>
      ) : null}
    </>
  );
}
