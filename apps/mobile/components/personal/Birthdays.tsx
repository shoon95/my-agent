import { currentSessionGeneration } from "../../lib/api/session";
import { ActionError, requestPersonal } from "../../lib/meetings/personal-api";
import type { BirthdayDay } from "../../lib/phone-data/birthdays";
import { birthdayPhone, switchBirthdays } from "../../lib/phone-data/birthdays";
import { accountQuery, queryClient, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { ACCOUNT_SETTINGS } from "../../lib/query/settings-target";
import { SettingsFooter, SettingsGroup, SettingsSwitch } from "../settings/settings-group";

/** 폰 연락처의 생일을 아침 브리핑에서 미리 알릴지. 읽을 수 없는 폰이나 옛 서버면 보이지 않는다. */
export function Birthdays() {
  const generation = currentSessionGeneration();
  const read = accountQuery("personal-today", () =>
    requestPersonal<BirthdayDay>(generation, "today"),
  );
  const { data, isError } = useScreenQuery(read);
  const save = useSave({
    target: ACCOUNT_SETTINGS,
    save: (on: boolean) => switchBirthdays(generation, on),
    onSaved: (day) => queryClient.setQueryData(read.queryKey, day),
    // 서버는 이미 바꿨을 수 있어 실제 상태를 다시 묻는다.
    onFailed: () => queryClient.invalidateQueries({ queryKey: read.queryKey }),
  });
  if (!birthdayPhone()) return null;
  if (!data)
    return isError ? (
      <SettingsFooter>지금 상태를 확인하지 못했어요. 이 화면을 다시 열어 주세요.</SettingsFooter>
    ) : null;
  if (data.birthdays === undefined) return null;
  const { birthdays } = data;
  let detail = "폰 연락처에 적힌 생일을 미리 알려 드려요.";
  if (birthdays) detail = `${birthdays.count}명의 생일을 알고 있어요.`;
  if (birthdays?.count === 0) detail = "연락처에 적힌 생일이 없어요.";
  if (isError) detail = "지금 상태를 확인하지 못했어요. 이 화면을 다시 열어 주세요.";
  if (save.error)
    detail =
      save.error instanceof ActionError
        ? save.error.message
        : "바뀌었는지 확인하지 못했어요. 이 화면을 다시 열면 지금 상태가 보여요.";
  return (
    <SettingsGroup footer="생일 3일 전과 그날 아침에 알려 드려요. 이름과 태어난 월일만 집 서버에 저장하고, AI 모델 회사로 보내지 않아요. 끄면 바로 지워요. 연락처 권한은 비서가 대화에서 연락처를 찾을 때도 써요.">
      <SettingsSwitch
        label="생일"
        detail={detail}
        value={!!birthdays}
        disabled={save.pending}
        onChange={save.run}
      />
    </SettingsGroup>
  );
}
