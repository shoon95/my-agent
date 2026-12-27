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
type Props = {
  payments: Payments;
  busy: boolean;
  save: (action: object) => void;
  onClose: () => void;
};

const groupsOf = ({ regular, maybe, hidden }: Payments) =>
  [
    { label: "정기 결제", found: regular },
    { label: "정기 결제일 수 있어요", found: maybe },
    { label: "숨긴 정기 결제", found: hidden },
  ].filter(({ found }) => found.length);

/** 오늘 화면의 한 줄. 숨긴 것만 있어도 되살릴 수 있게 보인다. */
export function paymentLine(payments: Payments | undefined) {
  const first = payments && groupsOf(payments)[0];
  return first && { title: first.label, value: `${first.found.length}건` };
}

/** 메일에서 찾은 정기 결제의 목록. */
export function RecurringPayments({ payments, busy, save, onClose }: Props) {
  const { total, hidden } = payments;
  const groups = groupsOf(payments);
  return (
    <FormModalSheet
      title="정기 결제"
      subtitle={total && `이번 달 예상 ${total}`}
      busy={busy}
      onClose={onClose}
    >
      {groups.map(({ label, found }) => (
        <SettingsGroup
          key={label}
          label={label}
          footer={
            label === groups[0]?.label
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
                    onPress={() => save({ action: "hidePayment", id, hidden: found !== hidden })}
                  />
                }
              />
            );
          })}
        </SettingsGroup>
      ))}
    </FormModalSheet>
  );
}
