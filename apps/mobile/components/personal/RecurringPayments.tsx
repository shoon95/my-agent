import { useState } from "react";
import { FormModalSheet } from "../native/form-modal-sheet";
import { NativeActionButton as Button } from "../native/native-action-button";
import { SettingsGroup, SettingsRow } from "../settings/settings-group";

type Payment = { id: number; name: string; detail: string; basis: string };
/** 글은 서버가 만든다. */
export type Payments = {
  total: string;
  regular: Payment[];
  maybe: Payment[];
  hidden: Payment[];
};
type Props = { payments: Payments; busy: boolean; save: (action: object) => void };

/** 메일에서 찾은 정기 결제. 하나도 없으면 자리를 만들지 않는다. */
export function RecurringPayments({ payments, busy, save }: Props) {
  const [open, setOpen] = useState(false);
  const { total, regular, maybe, hidden } = payments;
  const groups = [
    { label: "정기 결제", found: regular },
    { label: "정기 결제일 수 있어요", found: maybe },
    { label: "숨긴 정기 결제", found: hidden },
  ].filter(({ found }) => found.length);
  const [first] = groups;
  if (!first) return null;
  return (
    <>
      <SettingsGroup>
        <SettingsRow
          title={first.label}
          detail={`${first.found.length}개${total && `, 이번 달 예상 ${total}`}`}
          chevron="right"
          onPress={() => setOpen(true)}
        />
      </SettingsGroup>
      {open ? (
        <FormModalSheet
          title="정기 결제"
          subtitle={total && `이번 달 예상 ${total}`}
          busy={busy}
          onClose={() => setOpen(false)}
        >
          {groups.map(({ label, found }) => (
            <SettingsGroup
              key={label}
              label={label}
              footer={
                label === first.label
                  ? "결제 메일로 짐작한 목록이라 빠지거나 틀릴 수 있어요. 낯선 곳이 보이면 가짜 메일일 수 있어요. 메일의 링크를 누르지 말고 그곳의 앱에서 확인해 주세요."
                  : undefined
              }
            >
              {found.map(({ id, name, detail, basis }) => {
                const next = found === hidden ? "되살리기" : "숨기기";
                return (
                  <SettingsRow
                    key={id}
                    title={name}
                    detail={`${detail}\n${basis}`}
                    trailing={
                      <Button
                        label={next}
                        accessibilityLabel={`${name} ${next}`}
                        prominence="plain"
                        fill={false}
                        disabled={busy}
                        onPress={() =>
                          save({ action: "hidePayment", id, hidden: found !== hidden })
                        }
                      />
                    }
                  />
                );
              })}
            </SettingsGroup>
          ))}
        </FormModalSheet>
      ) : null}
    </>
  );
}
