import { useState } from "react";
import { SettingsGroup, SettingsRow } from "../settings/settings-group";

/** 연결한 메일에서 비서가 보는 것. 연결하기 전과 연결한 뒤에 같은 문장으로 알린다. */
export const mailReading =
  "비서는 최근 받은 메일 8통의 보낸 사람과 제목, 미리보기, 첨부 이름과 크기를 봐요. 아침에는 최근 10일 동안 주고받은 메일을 살펴 아직 답이 없는 메일과 메일에서 하겠다고 하신 일을 찾고, 그 메일의 받는 사람과 제목, 글 일부를 봐요. 하겠다고 하신 문장은 받는 사람, 제목과 함께 저장하고 기한이 지나고 한 달쯤 뒤에 지워요. 첨부 내용은 개인 대화나 비서 대화에서 물어보신 것만 열어 읽어요. 읽은 내용은 비서가 쓰는 AI 모델 회사로 전달돼요. 하루에 한 번은 영수증 같은 결제 메일에서 보낸 곳, 금액, 날짜를 찾아 저장하고 정기 결제를 알려 드려요. 이 일에는 AI 모델을 쓰지 않고, 찾은 내용도 보내지 않아요.";

/** 요점은 늘 보이고, 자세한 내용은 눌러서 펼친다. */
export function MailReading({ keep }: { keep?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <SettingsGroup footer={open ? [keep, mailReading].filter(Boolean).join(" ") : undefined}>
      <SettingsRow
        title="비서가 메일에서 보는 것"
        detail="답할 메일과 결제를 챙겨요. 읽은 내용은 AI 모델 회사로 전달돼요."
        chevron={open ? "down" : "right"}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
      />
    </SettingsGroup>
  );
}
