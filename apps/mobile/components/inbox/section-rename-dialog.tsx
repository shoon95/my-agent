import { useLingui } from "@lingui/react/macro";
import { BOT_SECTION_NAME_MAX_LENGTH } from "@rakazo/contracts";
import { useState } from "react";
import type { SectionRename } from "../../lib/inbox/use-inbox-chat-actions";
import { TextFieldDialog } from "../ui/name-dialog";

/** 섹션 제목의 … 메뉴에서 여는 이름 창. */
export function SectionRenameDialog({ rename }: { rename: SectionRename }) {
  const { t } = useLingui();
  const [draft, setDraft] = useState(rename.name);
  return (
    <TextFieldDialog
      title={t`Rename section`}
      submitLabel={t`Save`}
      value={draft}
      error={null}
      saving={false}
      input={{ maxLength: BOT_SECTION_NAME_MAX_LENGTH, selectTextOnFocus: true }}
      onChange={setDraft}
      onSubmit={rename.submit}
      onClose={rename.close}
    />
  );
}
